import { Prisma } from "@/generated/prisma/client";
import { workerCtx, type Ctx } from "@/lib/context";
import { inTransaction, prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { ConflictError, NotFoundError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { storage } from "@/modules/attachments/storage";
import { audit } from "@/modules/audit/audit";
import { assertCan, orgScopeWhere } from "@/modules/auth/permissions";

/**
 * Papierkorb für Tickets.
 *
 *  - „Löschen“ verschiebt ein Ticket in den Papierkorb (`deletedAt`, `deletedById`). Es verschwindet aus allen Listen,
 *    Ansichten und Zählern, aus Suche, Benachrichtigungen, Kundenseite und den Jobs des Workers (SLA, Wiedervorlage,
 *    Fälligkeit, Auto-Schließen) und ist nur noch in der Ansicht „Papierkorb“ zu sehen – direkt geöffnet schreibgeschützt.
 *  - „Wiederherstellen“ ist innerhalb der Aufbewahrungsfrist (`TICKET_TRASH_RETENTION_DAYS`, Standard 30 Tage)
 *    möglich; danach löscht der Worker das Ticket endgültig (Job `tickets.purge-trash`).
 *  - „Endgültig löschen“ sofort aus dem Papierkorb dürfen nur Administratoren (`ticket.purge`).
 *
 * Endgültig gelöscht werden Ticket, Nachrichten, Anhänge (auch die Dateien), Tags, Verknüpfungen, Benachrichtigungen
 * und Suchindex. Von eingegangenen E-Mails bleiben Kennungen, Absenderadresse und Eingangszeit (`purgedAt`): Nur so
 * erkennt der Abruf die E-Mail wieder und macht sie nicht erneut zum Ticket. Das Audit-Log bleibt unverändert – es hat
 * keinen Fremdschlüssel auf das Ticket und ist in der Datenbank unveränderlich.
 */

export function trashRetentionDays(): number {
  return env().TICKET_TRASH_RETENTION_DAYS;
}

/** Zeitpunkt, zu dem ein gelöschtes Ticket endgültig entfernt wird. */
export function purgeDate(deletedAt: Date): Date {
  return new Date(deletedAt.getTime() + trashRetentionDays() * 86_400_000);
}

export function trashMessage(number: number): string {
  return `Ticket #${number} liegt im Papierkorb. Stellen Sie es wieder her, um es zu bearbeiten.`;
}

/** Schreibende Vorgänge an einem Ticket im Papierkorb sind gesperrt – mit verständlicher Meldung statt „nicht gefunden“. */
export function assertNotInTrash(ticket: { number: number; deletedAt: Date | null }): void {
  if (ticket.deletedAt) throw new ConflictError(trashMessage(ticket.number));
}

function refWhere(ref: string): Prisma.TicketWhereInput {
  return /^\d{1,9}$/.test(ref) ? { number: Number(ref) } : { id: ref };
}

async function findInScope(ctx: Ctx, ref: string) {
  const ticket = await prisma.ticket.findFirst({
    where: { AND: [refWhere(ref), orgScopeWhere(ctx)] },
    select: { id: true, number: true, organizationId: true, deletedAt: true, assigneeId: true },
  });
  if (!ticket) throw new NotFoundError("Ticket");
  return ticket;
}

/** Sperrt die Ticketzeile bis zum Ende der Transaktion (gegen gleichzeitiges Löschen, Wiederherstellen, Buchen). */
async function lockTicket(tx: Prisma.TransactionClient, id: string) {
  const rows = await tx.$queryRaw<{ deletedAt: Date | null }[]>`SELECT "deletedAt" FROM "Ticket" WHERE "id" = ${id} FOR UPDATE`;
  if (rows.length === 0) throw new NotFoundError("Ticket");
  return rows[0]!;
}

/**
 * Was das Löschen verhindert:
 *  - Zeitbuchungen – gleich welchen Status. Freigegebene und exportierte Buchungen sind Abrechnungsbelege und müssen
 *    samt Ticket nachvollziehbar bleiben (exportierte lassen sich gar nicht löschen); aber auch Entwürfe sind
 *    erfasste Arbeitszeit, die beim endgültigen Löschen stillschweigend verloren ginge und bis dahin in Auswertungen
 *    ohne sichtbares Ticket stünde. Deshalb gilt: Zeiten vorher entfernen (Entwürfe löschen, Freigaben zurücknehmen) –
 *    ein Ticket mit exportierten Zeiten bleibt bestehen.
 *  - Timer – sie enthalten noch nicht gebuchte Arbeitszeit eines Mitarbeiters; erst stoppen und buchen oder verwerfen.
 *  - E-Mails, die gerade gesendet werden – eine Antwort ist unterwegs; nach dem Versand kann gelöscht werden.
 */
async function deletionBlocker(tx: Prisma.TransactionClient, ticket: { id: string; number: number }): Promise<string | null> {
  const entries = await tx.timeEntry.groupBy({ by: ["status"], where: { ticketId: ticket.id }, _count: { _all: true } });
  const total = entries.reduce((sum, e) => sum + e._count._all, 0);
  if (total > 0) {
    const exported = entries.find((e) => e.status === "EXPORTED")?._count._all ?? 0;
    const approved = entries.find((e) => e.status === "APPROVED")?._count._all ?? 0;
    const detail = exported > 0 ? ` (davon ${exported} bereits abgerechnet)` : approved > 0 ? ` (davon ${approved} freigegeben)` : "";
    const advice =
      exported > 0
        ? "Abgerechnete Zeiten lassen sich nicht entfernen – das Ticket bleibt deshalb bestehen."
        : "Bitte entfernen Sie die Zeiten vorher (Freigaben zurücknehmen, Buchungen löschen).";
    return `Ticket #${ticket.number} hat ${total === 1 ? "eine Zeitbuchung" : `${total} Zeitbuchungen`}${detail} und kann nicht gelöscht werden. ${advice}`;
  }
  const timers = await tx.timer.findMany({ where: { ticketId: ticket.id }, select: { user: { select: { name: true } } } });
  if (timers.length > 0) {
    return `Auf Ticket #${ticket.number} ${timers.length === 1 ? "läuft ein Timer" : "laufen Timer"} (${timers.map((t) => t.user.name).join(", ")}). Bitte den Timer zuerst stoppen und buchen oder verwerfen.`;
  }
  const sending = await tx.mailMessage.count({ where: { ticketId: ticket.id, direction: "OUTBOUND", status: { in: ["QUEUED", "SENDING"] } } });
  if (sending > 0) return `Zu Ticket #${ticket.number} wird gerade eine E-Mail gesendet. Bitte warten Sie den Versand ab und löschen Sie das Ticket danach.`;
  return null;
}

// ───────────────────────────── Löschen & Wiederherstellen ─────────────────────────────

export async function deleteTicket(ctx: Ctx, ref: string, now = new Date()) {
  assertCan(ctx, "ticket.delete");
  const found = await findInScope(ctx, ref);
  return inTransaction(prisma, async (tx) => {
    const locked = await lockTicket(tx, found.id);
    if (locked.deletedAt) throw new ConflictError(`Ticket #${found.number} liegt bereits im Papierkorb.`);
    const blocker = await deletionBlocker(tx, found);
    if (blocker) throw new ConflictError(blocker);
    await tx.ticket.update({ where: { id: found.id }, data: { deletedAt: now, deletedById: ctx.user?.id ?? null } });
    const purgeAt = purgeDate(now);
    await audit(tx, ctx, { action: "ticket.delete", entityType: "ticket", entityId: found.id, organizationId: found.organizationId, ticketId: found.id, metadata: { number: found.number, purgeAt: purgeAt.toISOString() } });
    return { id: found.id, number: found.number, deletedAt: now, purgeAt };
  });
}

export async function restoreTicket(ctx: Ctx, ref: string, now = new Date()) {
  assertCan(ctx, "ticket.delete");
  const found = await findInScope(ctx, ref);
  return inTransaction(prisma, async (tx) => {
    const locked = await lockTicket(tx, found.id);
    if (!locked.deletedAt) throw new ConflictError(`Ticket #${found.number} liegt nicht im Papierkorb.`);
    // Hat der Bearbeiter inzwischen keinen Zugang mehr (deaktiviert oder ohne Zugriff auf den Kunden), wird die Zuweisung aufgehoben.
    let unassigned: string | null = null;
    if (found.assigneeId) {
      const user = await tx.user.findUnique({ where: { id: found.assigneeId }, include: { organizationAccess: { select: { organizationId: true } } } });
      const allowed = user && user.isActive && (user.role === "ADMIN" || !user.restrictedToOrganizations || user.organizationAccess.some((a) => a.organizationId === found.organizationId));
      if (!allowed) unassigned = user?.name ?? "Unbekannt";
    }
    await tx.ticket.update({ where: { id: found.id }, data: { deletedAt: null, deletedById: null, updatedAt: now, ...(unassigned ? { assigneeId: null } : {}) } });
    await audit(tx, ctx, {
      action: "ticket.restore",
      entityType: "ticket",
      entityId: found.id,
      organizationId: found.organizationId,
      ticketId: found.id,
      metadata: { number: found.number, deletedAt: locked.deletedAt.toISOString(), ...(unassigned ? { unassigned } : {}) },
      ...(unassigned ? { changes: { assigneeId: { from: unassigned, to: null } } } : {}),
    });
    return { id: found.id, number: found.number };
  });
}

// ───────────────────────────── Endgültig löschen ─────────────────────────────

/**
 * Entfernt ein Ticket aus dem Papierkorb samt allem, was daran hängt. Läuft in einer Transaktion; die Dateien der
 * Anhänge werden erst nach dem erfolgreichen Abschluss aus der Ablage gelöscht.
 */
async function purgeCore(ctx: Ctx, ticket: { id: string; number: number; organizationId: string }, reason: "manual" | "retention", now: Date, options: { olderThan?: Date } = {}): Promise<boolean> {
  const result = await inTransaction(prisma, async (tx) => {
    const locked = await lockTicket(tx, ticket.id);
    // Inzwischen wiederhergestellt (oder beim Worker: die Frist ist durch erneutes Löschen neu angelaufen)?
    if (!locked.deletedAt || (options.olderThan && locked.deletedAt > options.olderThan)) return null;
    // Zweite Sicherung: Beim Löschen gab es keine Zeitbuchungen; der Fremdschlüssel würde sie ohnehin schützen.
    const blocker = await deletionBlocker(tx, ticket);
    if (blocker) throw new ConflictError(blocker);

    const attachments = await tx.attachment.findMany({ where: { ticketId: ticket.id }, select: { storageKey: true } });
    const inbound = await tx.mailMessage.findMany({ where: { ticketId: ticket.id, direction: "INBOUND" }, select: { id: true } });
    // Reihenfolge wegen der Fremdschlüssel: Anhänge und E-Mails hängen an Nachrichten, Nachrichten am Ticket.
    await tx.attachment.deleteMany({ where: { ticketId: ticket.id } });
    // Ausgehende E-Mails sind eigene Nachrichten und brauchen keinen Rest: Der Abruf erkennt eigene E-Mails am Absender.
    const outbound = await tx.mailMessage.deleteMany({ where: { ticketId: ticket.id, direction: "OUTBOUND" } });
    if (inbound.length) {
      const ids = inbound.map((m) => m.id);
      await tx.notification.deleteMany({ where: { mailMessageId: { in: ids } } });
      // Rest einer eingegangenen E-Mail: nur noch Kennungen, Absenderadresse und Eingangszeit – genau das, woran der
      // Abruf eine bereits übernommene E-Mail erkennt (`isAlreadyStored`). Inhalt, Betreff, Empfänger und die Angaben
      // zu einer Weiterleitung sind entfernt.
      await tx.mailMessage.updateMany({
        where: { id: { in: ids } },
        data: {
          purgedAt: now,
          status: "IGNORED",
          statusReason: `Ticket #${ticket.number} wurde endgültig gelöscht.`,
          ticketId: null,
          commentId: null,
          organizationId: null,
          subject: "",
          fromName: null,
          toRecipients: [],
          ccRecipients: [],
          replyToAddress: null,
          bodyHtml: "",
          bodyText: "",
          headers: Prisma.DbNull,
          // Weiterleitung eines Mitarbeiters: ursprünglicher Absender, Datum und Betreff gehören ebenfalls zum Inhalt.
          forwardOrigin: Prisma.DbNull,
          conversationId: null,
          inReplyTo: null,
          references: [],
          hasAttachments: false,
          attempts: 0,
          lastError: null,
          nextAttemptAt: null,
        },
      });
    }
    await tx.searchDocument.deleteMany({ where: { ticketId: ticket.id } });
    await tx.searchDocument.deleteMany({ where: { sourceType: "TICKET", sourceId: ticket.id } });
    await tx.comment.deleteMany({ where: { ticketId: ticket.id } });
    // Zusammengeführte Quelltickets verlieren den Verweis (sonst SetNull über den Fremdschlüssel – hier ausdrücklich).
    await tx.ticket.updateMany({ where: { mergedIntoId: ticket.id }, data: { mergedIntoId: null } });
    // Tags, Verknüpfungen, Benachrichtigungen und Timer folgen über ON DELETE CASCADE.
    await tx.ticket.delete({ where: { id: ticket.id } });
    await audit(tx, ctx, {
      action: "ticket.purge",
      entityType: "ticket",
      entityId: ticket.id,
      organizationId: ticket.organizationId,
      ticketId: ticket.id,
      metadata: { number: ticket.number, reason, deletedAt: locked.deletedAt.toISOString(), attachments: attachments.length, mails: inbound.length + outbound.count },
    });
    return attachments.map((a) => a.storageKey);
  });
  if (!result) return false;
  for (const key of result) {
    await storage().delete(key).catch((err) => logger.warn({ err, storageKey: key }, "Datei eines gelöschten Tickets konnte nicht entfernt werden"));
  }
  return true;
}

/** „Endgültig löschen“ aus dem Papierkorb – nur Administratoren. */
export async function purgeTicket(ctx: Ctx, ref: string, now = new Date()) {
  assertCan(ctx, "ticket.purge");
  const found = await findInScope(ctx, ref);
  if (!found.deletedAt) throw new ConflictError(`Ticket #${found.number} liegt nicht im Papierkorb. Endgültig löschen lassen sich nur Tickets aus dem Papierkorb.`);
  await purgeCore(ctx, found, "manual", now);
  return { id: found.id, number: found.number };
}

/** Hintergrundjob `tickets.purge-trash`: Tickets, deren Aufbewahrungsfrist im Papierkorb abgelaufen ist, endgültig löschen. */
export async function purgeExpiredTickets(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - trashRetentionDays() * 86_400_000);
  const expired = await prisma.ticket.findMany({ where: { deletedAt: { lte: cutoff } }, select: { id: true, number: true, organizationId: true }, orderBy: { deletedAt: "asc" }, take: 200 });
  let purged = 0;
  for (const ticket of expired) {
    try {
      if (await purgeCore(workerCtx(), ticket, "retention", now, { olderThan: cutoff })) purged++;
    } catch (err) {
      // Ein einzelnes Ticket darf den Lauf nicht abbrechen; es bleibt im Papierkorb und wird beim nächsten Lauf erneut versucht.
      logger.error({ err, ticketId: ticket.id }, "Ticket konnte nicht endgültig gelöscht werden");
    }
  }
  return purged;
}

// ───────────────────────────── Massenaktionen ─────────────────────────────

type BulkResult = { done: number; skipped: { id: string; reason: string }[] };

async function each(ticketIds: string[], fn: (id: string) => Promise<unknown>): Promise<BulkResult> {
  const result: BulkResult = { done: 0, skipped: [] };
  for (const id of [...new Set(ticketIds)]) {
    try {
      await fn(id);
      result.done++;
    } catch (err) {
      if (err instanceof ConflictError || err instanceof NotFoundError) result.skipped.push({ id, reason: err.message });
      else throw err;
    }
  }
  return result;
}

export async function bulkDeleteTickets(ctx: Ctx, ticketIds: string[], now = new Date()) {
  assertCan(ctx, "ticket.delete");
  return each(ticketIds, (id) => deleteTicket(ctx, id, now));
}

export async function bulkRestoreTickets(ctx: Ctx, ticketIds: string[], now = new Date()) {
  assertCan(ctx, "ticket.delete");
  return each(ticketIds, (id) => restoreTicket(ctx, id, now));
}

export async function bulkPurgeTickets(ctx: Ctx, ticketIds: string[], now = new Date()) {
  assertCan(ctx, "ticket.purge");
  return each(ticketIds, (id) => purgeTicket(ctx, id, now));
}
