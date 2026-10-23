import type { z } from "zod";
import type { Ctx } from "@/lib/context";
import { inTransaction, prisma, type Db } from "@/lib/db";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { ACTIVE_STATUSES } from "@/lib/labels";
import { logger } from "@/lib/logger";
import { audit } from "@/modules/audit/audit";
import { assertCan } from "@/modules/auth/permissions";
import { buildHolidayCalendar, GERMAN_STATES, type GermanState, type HolidayCalendar, type HolidayConfig } from "./holidays";
import type { customHolidaySchema, holidaySettingsSchema } from "./holiday-schemas";
import { addBusinessMinutes, type BusinessHours, type SlaPolicyLike } from "./sla";

/**
 * Feiertagskalender der SLA (Verwaltung → SLA → Feiertage): Einstellungen laden und ändern, eigene Tage pflegen und –
 * nach jeder Änderung – die Fristen offener Tickets neu berechnen (Job `sla.recompute`).
 */

const SETTINGS_ID = "default";

/** Fehlt die Zeile (z. B. in einer frisch geleerten Testdatenbank), gelten die Vorgaben der Migration. */
export async function loadHolidayConfig(db: Db = prisma): Promise<HolidayConfig> {
  // Nacheinander: `db` kann eine Transaktion sein (eine Verbindung, keine parallelen Abfragen).
  const settings = await db.holidaySettings.findUnique({ where: { id: SETTINGS_ID } });
  const custom = await db.customHoliday.findMany({ orderBy: { date: "asc" }, select: { date: true, name: true, recurring: true } });
  return {
    statutoryEnabled: settings?.statutoryEnabled ?? true,
    state: (settings?.state as GermanState | null | undefined) ?? null,
    custom: custom.map((c) => ({ date: c.date.toISOString().slice(0, 10), name: c.name, recurring: c.recurring })),
  };
}

export async function loadHolidayCalendar(db: Db = prisma): Promise<HolidayCalendar> {
  return buildHolidayCalendar(await loadHolidayConfig(db));
}

/** Richtlinie mit Feiertagen – sofern sie Feiertage berücksichtigt (`observeHolidays`). */
export function withHolidays<T extends BusinessHours & { observeHolidays?: boolean }>(policy: T, calendar: HolidayCalendar): T {
  return { ...policy, holidays: policy.observeHolidays === false ? null : calendar };
}

/** Merkt eine Neuberechnung der Fristen offener Tickets vor (in der Transaktion der Änderung). */
export async function requestSlaRecompute(db: Db, now = new Date()): Promise<void> {
  await db.holidaySettings.upsert({ where: { id: SETTINGS_ID }, create: { id: SETTINGS_ID, recomputeRequestedAt: now }, update: { recomputeRequestedAt: now } });
}

// ───────────────────────────── Verwaltung ─────────────────────────────

export async function getHolidaySettings(ctx: Ctx, year: number) {
  assertCan(ctx, "catalog.manage");
  const [settings, custom, config] = await Promise.all([
    prisma.holidaySettings.findUnique({ where: { id: SETTINGS_ID } }),
    prisma.customHoliday.findMany({ orderBy: [{ recurring: "desc" }, { date: "asc" }] }),
    loadHolidayConfig(),
  ]);
  const calendar = buildHolidayCalendar(config);
  return {
    statutoryEnabled: config.statutoryEnabled,
    state: config.state,
    states: GERMAN_STATES,
    year,
    /** Alle Feiertage des Jahres, wie sie die SLA-Berechnung verwendet. */
    holidays: calendar.holidaysIn(year),
    custom: custom.map((c) => ({ id: c.id, date: c.date.toISOString().slice(0, 10), name: c.name, recurring: c.recurring })),
    /** Neuberechnung der Fristen offener Tickets: vorgemerkt seit bzw. zuletzt ausgeführt (mit Anzahl geänderter Tickets). */
    recomputeRequestedAt: settings?.recomputeRequestedAt ?? null,
    lastRecomputeAt: settings?.lastRecomputeAt ?? null,
    lastRecomputeCount: settings?.lastRecomputeCount ?? null,
  };
}
export type HolidaySettingsView = Awaited<ReturnType<typeof getHolidaySettings>>;

export async function updateHolidaySettings(ctx: Ctx, input: z.output<typeof holidaySettingsSchema>, now = new Date()) {
  assertCan(ctx, "catalog.manage");
  await inTransaction(prisma, async (tx) => {
    const before = await tx.holidaySettings.findUnique({ where: { id: SETTINGS_ID } });
    const data = { statutoryEnabled: input.statutoryEnabled, state: input.state, updatedById: ctx.user?.id ?? null, recomputeRequestedAt: now };
    await tx.holidaySettings.upsert({ where: { id: SETTINGS_ID }, create: { id: SETTINGS_ID, ...data }, update: data });
    await audit(tx, ctx, {
      action: "holiday.settings",
      entityType: "holiday_settings",
      entityId: SETTINGS_ID,
      changes: {
        ...(before?.statutoryEnabled !== input.statutoryEnabled ? { statutoryEnabled: { from: before?.statutoryEnabled ?? true, to: input.statutoryEnabled } } : {}),
        ...((before?.state ?? null) !== input.state ? { state: { from: before?.state ?? null, to: input.state } } : {}),
      },
    });
  });
}

export async function addCustomHoliday(ctx: Ctx, input: z.output<typeof customHolidaySchema>, now = new Date()) {
  assertCan(ctx, "catalog.manage");
  return inTransaction(prisma, async (tx) => {
    const date = new Date(`${input.date}T00:00:00Z`);
    const duplicate = await tx.customHoliday.findFirst({ where: { date, recurring: input.recurring } });
    if (duplicate) throw new ValidationError(`Für diesen Tag ist bereits „${duplicate.name}“ eingetragen.`);
    const created = await tx.customHoliday.create({ data: { date, name: input.name, recurring: input.recurring } });
    await requestSlaRecompute(tx, now);
    await audit(tx, ctx, { action: "holiday.create", entityType: "custom_holiday", entityId: created.id, metadata: { date: input.date, name: input.name, recurring: input.recurring } });
    return { id: created.id };
  });
}

export async function deleteCustomHoliday(ctx: Ctx, id: string, now = new Date()) {
  assertCan(ctx, "catalog.manage");
  await inTransaction(prisma, async (tx) => {
    const existing = await tx.customHoliday.findUnique({ where: { id } });
    if (!existing) throw new NotFoundError("Freier Tag");
    await tx.customHoliday.delete({ where: { id } });
    await requestSlaRecompute(tx, now);
    await audit(tx, ctx, { action: "holiday.delete", entityType: "custom_holiday", entityId: id, metadata: { date: existing.date.toISOString().slice(0, 10), name: existing.name, recurring: existing.recurring } });
  });
}

// ───────────────────────────── Neuberechnung ─────────────────────────────

/**
 * Berechnet die SLA-Fristen aller offenen Tickets nach den aktuellen Feiertagen neu – nach denselben Regeln wie eine
 * Neuberechnung bei Prioritätswechsel (ab Anlage, zuzüglich pausierter Geschäftszeit). Bereits erfolgte erste Reaktionen
 * bleiben unberührt. Läuft nur, wenn eine Änderung vorgemerkt ist; die Marke wird nur entfernt, wenn sich seither nichts
 * geändert hat (sonst folgt ein weiterer Lauf).
 */
export async function processSlaRecompute(now = new Date()): Promise<number> {
  const settings = await prisma.holidaySettings.findUnique({ where: { id: SETTINGS_ID } });
  const requestedAt = settings?.recomputeRequestedAt;
  if (!requestedAt) return 0;
  const calendar = await loadHolidayCalendar();
  const policies = new Map<string, SlaPolicyLike & { observeHolidays: boolean }>((await prisma.slaPolicy.findMany({ include: { targets: true } })).map((p) => [p.id, p]));
  let changed = 0;
  let cursor: string | undefined;
  for (;;) {
    const tickets = await prisma.ticket.findMany({
      where: { status: { in: ACTIVE_STATUSES }, deletedAt: null, mergedIntoId: null, slaPolicyId: { not: null } },
      select: { id: true, slaPolicyId: true, priority: true, createdAt: true, firstRespondedAt: true, firstResponseDueAt: true, resolutionDueAt: true, slaPausedMinutes: true },
      orderBy: { id: "asc" },
      take: 500,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (tickets.length === 0) break;
    cursor = tickets.at(-1)!.id;
    for (const t of tickets) {
      const policy = policies.get(t.slaPolicyId!);
      const target = policy?.targets.find((x) => x.priority === t.priority);
      if (!policy || !target) continue;
      const bh = withHolidays(policy, calendar);
      const firstResponseDueAt = t.firstRespondedAt ? t.firstResponseDueAt : addBusinessMinutes(t.createdAt, target.firstResponseMinutes, bh);
      const resolutionDueAt = addBusinessMinutes(t.createdAt, target.resolutionMinutes + t.slaPausedMinutes, bh);
      if (firstResponseDueAt?.getTime() === t.firstResponseDueAt?.getTime() && resolutionDueAt.getTime() === t.resolutionDueAt?.getTime()) continue;
      // Nur, wenn sich die Ausgangswerte nicht inzwischen geändert haben (gleichzeitige Bearbeitung gewinnt).
      const result = await prisma.ticket.updateMany({
        where: { id: t.id, priority: t.priority, slaPolicyId: t.slaPolicyId, slaPausedMinutes: t.slaPausedMinutes, firstRespondedAt: t.firstRespondedAt },
        data: { firstResponseDueAt, resolutionDueAt },
      });
      changed += result.count;
    }
  }
  const done = await prisma.holidaySettings.updateMany({ where: { id: SETTINGS_ID, recomputeRequestedAt: requestedAt }, data: { recomputeRequestedAt: null, lastRecomputeAt: now, lastRecomputeCount: changed } });
  if (done.count > 0 && changed > 0) {
    await audit(prisma, { actorType: "WORKER", user: null, scope: { kind: "all" } }, { action: "sla.recompute", entityType: "holiday_settings", entityId: SETTINGS_ID, metadata: { tickets: changed } });
    logger.info({ tickets: changed }, "SLA-Fristen nach geänderten Feiertagen neu berechnet");
  }
  return changed;
}
