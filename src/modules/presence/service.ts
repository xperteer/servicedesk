import { z } from "zod";
import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { NotFoundError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { redisReady } from "@/lib/redis";
import { assertCan, orgScopeWhere, requireUser } from "@/modules/auth/permissions";

/**
 * Anwesenheit im Ticket („Alex sieht sich das Ticket an“, „Alex schreibt eine Antwort …“) – Kollisionserkennung für
 * das Team. Die Seite meldet sich alle 15 s (Herzschlag) und fragt alle 10 s ab. Gespeichert wird nur kurzlebig in
 * Redis (Ablauf nach 40 s ohne Herzschlag), nie in der Datenbank, nie im Audit-Log: Anwesenheit ist reine Information –
 * ein geöffnetes Ticket ist keine Arbeitszeit und erzeugt keine Zeitbuchung (docs/ARCHITECTURE.md, Zeiterfassung).
 * Ist Redis nicht erreichbar, liefert die Schnittstelle `available: false` und die Oberfläche zeigt nichts an.
 */

/** Ohne Herzschlag gilt ein Betrachter nach dieser Zeit als gegangen. */
export const PRESENCE_TTL_MS = 40_000;

export const presenceSchema = z.object({
  /** Schreibt der Mitarbeiter gerade – eine öffentliche Antwort oder eine interne Notiz? */
  typing: z.enum(["reply", "note"]).nullable().default(null),
});

type Entry = { name: string; typing: "reply" | "note" | null; since: string };

/**
 * `stamp`: Stand des Tickets (letzte Änderung bzw. jüngste Nachricht). Ändert er sich, lädt das offene Ticket neu –
 * so erscheinen Antworten anderer ohne Neuladen der Seite, mit derselben Abfrage wie die Anwesenheit (alle 10 s).
 */
export type PresenceView = { available: boolean; others: { userId: string; name: string; typing: "reply" | "note" | null; since: string }[]; stamp?: string | null };

const keyOf = (ticketId: string) => `sd:presence:${ticketId}`;

async function accessibleTicket(ctx: Ctx, ref: string): Promise<{ id: string; stamp: string }> {
  assertCan(ctx, "ticket.read");
  const ticket = await prisma.ticket.findFirst({
    where: { AND: [/^\d{1,9}$/.test(ref) ? { number: Number(ref) } : { id: ref }, orgScopeWhere(ctx)] },
    select: { id: true, updatedAt: true, comments: { orderBy: { createdAt: "desc" }, take: 1, select: { id: true, editedAt: true } } },
  });
  if (!ticket) throw new NotFoundError("Ticket");
  const last = ticket.comments[0];
  // Aufgaben (Checkliste) ändern das Ticket selbst nicht – ihr Stand gehört trotzdem in den Stempel.
  const tasks: { _count: number; _max: { updatedAt: Date | null } } = await prisma.ticketTask.aggregate({ where: { ticketId: ticket.id }, _count: true, _max: { updatedAt: true } });
  return { id: ticket.id, stamp: [ticket.updatedAt.toISOString(), last?.id ?? "", last?.editedAt?.toISOString() ?? "", tasks._count, tasks._max.updatedAt?.toISOString() ?? ""].join("|") };
}

async function accessibleTicketId(ctx: Ctx, ref: string): Promise<string> {
  return (await accessibleTicket(ctx, ref)).id;
}

/** Andere Mitarbeiter, die das Ticket gerade geöffnet haben (ohne den Aufrufer). */
async function readOthers(ticketId: string, selfId: string, now: number): Promise<PresenceView> {
  const client = await redisReady();
  const key = keyOf(ticketId);
  // Sortierte Menge: Mitglied = Benutzer, Wert = Ablaufzeitpunkt; dazu je Benutzer Name und Schreibstatus.
  await client.zremrangebyscore(key, 0, now);
  const ids = (await client.zrangebyscore(key, now, "+inf")).filter((id) => id !== selfId);
  if (ids.length === 0) return { available: true, others: [] };
  const raw = await client.hmget(`${key}:info`, ...ids);
  const others = ids.flatMap((userId, i) => {
    try {
      const entry = JSON.parse(raw[i] ?? "null") as Entry | null;
      return entry ? [{ userId, name: entry.name, typing: entry.typing, since: entry.since }] : [];
    } catch {
      return [];
    }
  });
  return { available: true, others: others.sort((a, b) => a.since.localeCompare(b.since)) };
}

function unavailable(err: unknown): PresenceView {
  logger.debug({ err: err instanceof Error ? err.message : String(err) }, "Anwesenheit nicht verfügbar");
  return { available: false, others: [] };
}

export async function getPresence(ctx: Ctx, ref: string, now = Date.now()): Promise<PresenceView> {
  const user = requireUser(ctx);
  const { id: ticketId, stamp } = await accessibleTicket(ctx, ref);
  try {
    return { ...(await readOthers(ticketId, user.id, now)), stamp };
  } catch (err) {
    return { ...unavailable(err), stamp };
  }
}

/** Herzschlag: „ich bin hier“ (und ggf. „ich schreibe“) – liefert gleich die anderen Anwesenden. */
export async function heartbeat(ctx: Ctx, ref: string, input: z.output<typeof presenceSchema>, now = Date.now()): Promise<PresenceView> {
  const user = requireUser(ctx);
  const { id: ticketId, stamp } = await accessibleTicket(ctx, ref);
  try {
    const client = await redisReady();
    const key = keyOf(ticketId);
    const previous = JSON.parse((await client.hget(`${key}:info`, user.id)) ?? "null") as Entry | null;
    // „seit“ bleibt beim Schreiben stehen, solange sich die Art nicht ändert (für die Anzeige „schreibt seit …“).
    const since = previous && previous.typing === input.typing ? previous.since : new Date(now).toISOString();
    const entry: Entry = { name: user.name, typing: input.typing, since };
    await client
      .multi()
      .zadd(key, now + PRESENCE_TTL_MS, user.id)
      .hset(`${key}:info`, user.id, JSON.stringify(entry))
      .pexpire(key, PRESENCE_TTL_MS * 2)
      .pexpire(`${key}:info`, PRESENCE_TTL_MS * 2)
      .exec();
    return { ...(await readOthers(ticketId, user.id, now)), stamp };
  } catch (err) {
    return { ...unavailable(err), stamp };
  }
}

/** Ticket verlassen (Seite geschlossen oder gewechselt). */
export async function leave(ctx: Ctx, ref: string): Promise<void> {
  const user = requireUser(ctx);
  const ticketId = await accessibleTicketId(ctx, ref);
  try {
    const client = await redisReady();
    await client.multi().zrem(keyOf(ticketId), user.id).hdel(`${keyOf(ticketId)}:info`, user.id).exec();
  } catch (err) {
    unavailable(err);
  }
}
