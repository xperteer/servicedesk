import { createHash } from "node:crypto";
import type { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import type { TimeEntrySource } from "@/generated/prisma/enums";
import type { Ctx } from "@/lib/context";
import { businessDay, dayToDate } from "@/lib/dates";
import { inTransaction, prisma, type Db } from "@/lib/db";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { audit } from "@/modules/audit/audit";
import { assertCan, can, orgScopeWhere, requireUser } from "@/modules/auth/permissions";
import { emit } from "@/modules/events/outbox";
import { markConnectionBooked, releaseConnectionOf } from "@/modules/teamviewer/direct-service";
import { assertNotInTrash } from "@/modules/tickets/trash";
import { recomputeBillingStatus } from "./billing-status";
import { decimal, toCsv } from "./csv";
import { quotaPeriodRange } from "./quota";
import { amountCents, NO_ROUNDING, roundBillableMinutes, type RoundingRule } from "./rounding";
import type { createTimeEntrySchema, exportSchema, stopTimerSchema, TimeEntryFilter, updateTimeEntrySchema } from "./schemas";

type Tx = Prisma.TransactionClient;
type CreateData = z.output<typeof createTimeEntrySchema>;
type UpdateData = z.output<typeof updateTimeEntrySchema>;
type StopData = z.output<typeof stopTimerSchema>;
type ExportData = z.output<typeof exportSchema>;

const day = dayToDate;
const ticketRef = (ref: string): Prisma.TicketWhereInput => (/^\d{1,9}$/.test(ref) ? { number: Number(ref) } : { id: ref });

// ───────────────────────────── Sätze & Rundung ─────────────────────────────

/**
 * Stundensatz in der Reihenfolge: vertraglicher Satz der Leistungsart → Standardsatz des Vertrags
 * → Standardsatz der Leistungsart → Standardsatz des Kunden. Liefert null, wenn nirgends ein Satz hinterlegt ist.
 */
export async function resolveHourlyRate(db: Db, input: { contractId: string | null; serviceTypeId: string; organizationId: string }): Promise<number | null> {
  if (input.contractId) {
    const contract = await db.supportContract.findUnique({
      where: { id: input.contractId },
      select: { hourlyRateCents: true, rates: { where: { serviceTypeId: input.serviceTypeId }, select: { hourlyRateCents: true } } },
    });
    if (contract) return contract.rates[0]?.hourlyRateCents ?? contract.hourlyRateCents;
  }
  const serviceType = await db.serviceType.findUnique({ where: { id: input.serviceTypeId }, select: { defaultHourlyRateCents: true } });
  if (serviceType?.defaultHourlyRateCents != null) return serviceType.defaultHourlyRateCents;
  const organization = await db.organization.findUnique({ where: { id: input.organizationId }, select: { defaultHourlyRateCents: true } });
  return organization?.defaultHourlyRateCents ?? null;
}

async function roundingRule(db: Db, contractId: string | null): Promise<RoundingRule> {
  if (!contractId) return NO_ROUNDING;
  const c = await db.supportContract.findUnique({ where: { id: contractId }, select: { roundingMode: true, roundingIncrementMinutes: true, minimumMinutes: true } });
  return c ? { mode: c.roundingMode, incrementMinutes: c.roundingIncrementMinutes, minimumMinutes: c.minimumMinutes } : NO_ROUNDING;
}

/**
 * Bewertet eine Buchung. `keepRateCents` erhält den bereits festgehaltenen Stundensatz (Momentaufnahme),
 * z. B. wenn an einer Buchung nur Beschreibung oder Dauer geändert werden.
 */
async function priceEntry(
  db: Db,
  input: { contractId: string | null; serviceTypeId: string; organizationId: string; durationMinutes: number; billable: boolean; keepRateCents?: number },
) {
  const resolved = input.keepRateCents ?? (await resolveHourlyRate(db, input));
  if (input.billable && resolved === null) {
    // Abrechenbare Zeit ohne Satz würde stillschweigend mit 0 € exportiert.
    throw new ValidationError("Für diese Buchung ist kein Stundensatz hinterlegt (Vertrag, Leistungsart oder Kunde). Bitte einen Satz pflegen oder die Zeit als nicht abrechenbar buchen.");
  }
  const hourlyRateCents = resolved ?? 0;
  const billableMinutes = input.billable ? roundBillableMinutes(input.durationMinutes, await roundingRule(db, input.contractId)) : 0;
  return { hourlyRateCents, billableMinutes, amountCents: amountCents(billableMinutes, hourlyRateCents) };
}

// ───────────────────────────── Buchungen ─────────────────────────────

async function insertEntry(
  tx: Tx,
  ctx: Ctx,
  input: CreateData & { source: TimeEntrySource; startedAt?: Date | null; endedAt?: Date | null },
) {
  const user = requireUser(ctx);
  const ticket = await tx.ticket.findFirst({
    where: { AND: [ticketRef(input.ticketId), orgScopeWhere(ctx)] },
    select: { id: true, number: true, organizationId: true, contractId: true, deletedAt: true },
  });
  if (!ticket) throw new NotFoundError("Ticket");
  assertNotInTrash(ticket);
  const serviceType = await tx.serviceType.findUnique({ where: { id: input.serviceTypeId } });
  if (!serviceType || !serviceType.isActive) throw new ValidationError("Die gewählte Leistungsart existiert nicht oder ist deaktiviert.");

  const billable = input.billable ?? serviceType.billableByDefault;
  const price = await priceEntry(tx, { contractId: ticket.contractId, serviceTypeId: serviceType.id, organizationId: ticket.organizationId, durationMinutes: input.durationMinutes, billable });
  const entry = await tx.timeEntry.create({
    data: {
      ticketId: ticket.id,
      organizationId: ticket.organizationId,
      userId: user.id,
      serviceTypeId: serviceType.id,
      contractId: ticket.contractId,
      workDate: day(input.workDate),
      startedAt: input.startedAt ?? null,
      endedAt: input.endedAt ?? null,
      durationMinutes: input.durationMinutes,
      billable,
      description: input.description,
      source: input.source,
      ...price,
    },
  });
  await recomputeBillingStatus(tx, ticket.id);
  await audit(tx, ctx, {
    action: "time_entry.create",
    entityType: "time_entry",
    entityId: entry.id,
    organizationId: ticket.organizationId,
    ticketId: ticket.id,
    metadata: { durationMinutes: entry.durationMinutes, billableMinutes: entry.billableMinutes, billable, serviceType: serviceType.name, source: input.source },
  });
  await emit(tx, { type: "time_entry.created", ticketId: ticket.id, organizationId: ticket.organizationId, timeEntryId: entry.id });
  return entry;
}

export async function createTimeEntry(ctx: Ctx, input: CreateData) {
  assertCan(ctx, "time.write");
  const entry = await inTransaction(prisma, async (tx) => {
    const created = await insertEntry(tx, ctx, { ...input, source: "MANUAL" });
    if (input.remoteConnectionId) await markConnectionBooked(tx, ctx, { remoteConnectionId: input.remoteConnectionId, timeEntryId: created.id, organizationId: created.organizationId });
    return created;
  });
  return { id: entry.id };
}

/** Lädt eine Buchung im Kundenumfang; Änderungen nur durch den Eigentümer oder mit übergreifender Berechtigung. */
async function loadOwnEntry(tx: Tx, ctx: Ctx, id: string) {
  const user = requireUser(ctx);
  const entry = await tx.timeEntry.findFirst({ where: { id, ...orgScopeWhere(ctx) } });
  if (!entry) throw new NotFoundError("Zeitbuchung");
  if (entry.userId !== user.id && !can(ctx, "time.approveAny")) throw new ForbiddenError("Fremde Zeitbuchungen können nicht geändert werden.");
  return entry;
}

export async function updateTimeEntry(ctx: Ctx, id: string, patch: UpdateData) {
  assertCan(ctx, "time.write");
  return inTransaction(prisma, async (tx) => {
    const entry = await loadOwnEntry(tx, ctx, id);
    if (entry.status !== "DRAFT") throw new ConflictError("Freigegebene oder exportierte Buchungen können nicht mehr geändert werden.");
    const serviceTypeId = patch.serviceTypeId ?? entry.serviceTypeId;
    if (patch.serviceTypeId && patch.serviceTypeId !== entry.serviceTypeId) {
      const st = await tx.serviceType.findUnique({ where: { id: patch.serviceTypeId } });
      if (!st || !st.isActive) throw new ValidationError("Die gewählte Leistungsart existiert nicht oder ist deaktiviert.");
    }
    const durationMinutes = patch.durationMinutes ?? entry.durationMinutes;
    const billable = patch.billable ?? entry.billable;
    // Neu bewertet wird nur, was sich fachlich geändert hat: Der Stundensatz bleibt die Momentaufnahme
    // vom Buchungszeitpunkt, außer die Leistungsart wechselt; die Rundung nur bei geänderter Dauer/Abrechenbarkeit.
    const typeChanged = serviceTypeId !== entry.serviceTypeId;
    const quantityChanged = durationMinutes !== entry.durationMinutes || billable !== entry.billable;
    const price =
      typeChanged || quantityChanged
        ? await priceEntry(tx, {
            contractId: entry.contractId,
            serviceTypeId,
            organizationId: entry.organizationId,
            durationMinutes,
            billable,
            // Wechsel der Leistungsart – oder eine Buchung, die bisher ohne Satz (nicht abrechenbar) war – ermittelt den Satz neu.
            keepRateCents: typeChanged || (billable && !entry.billable) ? undefined : entry.hourlyRateCents,
          })
        : {};
    await tx.timeEntry.update({
      where: { id: entry.id },
      data: {
        serviceTypeId,
        durationMinutes,
        billable,
        description: patch.description ?? entry.description,
        workDate: patch.workDate ? day(patch.workDate) : entry.workDate,
        ...price,
      },
    });
    await recomputeBillingStatus(tx, entry.ticketId);
    await audit(tx, ctx, {
      action: "time_entry.update",
      entityType: "time_entry",
      entityId: entry.id,
      organizationId: entry.organizationId,
      ticketId: entry.ticketId,
      changes: {
        ...(durationMinutes !== entry.durationMinutes ? { durationMinutes: { from: entry.durationMinutes, to: durationMinutes } } : {}),
        ...(billable !== entry.billable ? { billable: { from: entry.billable, to: billable } } : {}),
        ...(patch.description && patch.description !== entry.description ? { description: { from: entry.description, to: patch.description } } : {}),
      },
    });
    return { id: entry.id };
  });
}

export async function deleteTimeEntry(ctx: Ctx, id: string) {
  assertCan(ctx, "time.write");
  await inTransaction(prisma, async (tx) => {
    const entry = await loadOwnEntry(tx, ctx, id);
    if (entry.status !== "DRAFT") throw new ConflictError("Freigegebene oder exportierte Buchungen können nicht gelöscht werden.");
    await releaseConnectionOf(tx, entry.id);
    await tx.timeEntry.delete({ where: { id: entry.id } });
    await recomputeBillingStatus(tx, entry.ticketId);
    await audit(tx, ctx, {
      action: "time_entry.delete",
      entityType: "time_entry",
      entityId: entry.id,
      organizationId: entry.organizationId,
      ticketId: entry.ticketId,
      metadata: { durationMinutes: entry.durationMinutes, description: entry.description },
    });
  });
}

/** Freigabe (DRAFT → APPROVED) bzw. Rücknahme (APPROVED → DRAFT). Eigene Buchungen darf jeder freigeben, fremde nur mit Berechtigung. */
export async function setApproval(ctx: Ctx, ids: string[], approve: boolean) {
  assertCan(ctx, "time.write");
  const user = requireUser(ctx);
  return inTransaction(prisma, async (tx) => {
    const entries = await tx.timeEntry.findMany({ where: { id: { in: ids }, ...orgScopeWhere(ctx) } });
    if (entries.length !== new Set(ids).size) throw new NotFoundError("Zeitbuchung");
    const from = approve ? "DRAFT" : "APPROVED";
    const changed: string[] = [];
    for (const entry of entries) {
      if (entry.userId !== user.id && !can(ctx, "time.approveAny")) throw new ForbiddenError("Fremde Zeitbuchungen dürfen nur Administratoren freigeben.");
      if (entry.status === "EXPORTED") throw new ConflictError("Exportierte Buchungen können nicht mehr geändert werden.");
      if (entry.status !== from) continue;
      // Eine Freigabe kann nur zurücknehmen, wer sie erteilt hat – oder ein Administrator.
      if (!approve && entry.approvedById !== user.id && !can(ctx, "time.approveAny")) {
        throw new ForbiddenError("Diese Buchung wurde von einem Administrator freigegeben und kann nur von einem Administrator zurückgenommen werden.");
      }
      await tx.timeEntry.update({
        where: { id: entry.id },
        data: approve ? { status: "APPROVED", approvedById: user.id, approvedAt: new Date() } : { status: "DRAFT", approvedById: null, approvedAt: null },
      });
      await audit(tx, ctx, {
        action: approve ? "time_entry.approve" : "time_entry.unapprove",
        entityType: "time_entry",
        entityId: entry.id,
        organizationId: entry.organizationId,
        ticketId: entry.ticketId,
        metadata: { durationMinutes: entry.durationMinutes, billableMinutes: entry.billableMinutes },
      });
      changed.push(entry.id);
    }
    for (const ticketId of new Set(entries.map((e) => e.ticketId))) await recomputeBillingStatus(tx, ticketId);
    return { changed: changed.length };
  });
}

function entryWhere(ctx: Ctx, filter: TimeEntryFilter): Prisma.TimeEntryWhereInput {
  return {
    ...orgScopeWhere(ctx),
    ...(filter.ticketId ? { ticket: ticketRef(filter.ticketId) } : {}),
    ...(filter.organizationId?.length ? { AND: [{ organizationId: { in: filter.organizationId } }] } : {}),
    ...(filter.userId?.length ? { userId: { in: filter.userId } } : {}),
    ...(filter.status?.length ? { status: { in: filter.status } } : {}),
    ...(filter.billable !== undefined ? { billable: filter.billable } : {}),
    ...(filter.from || filter.to ? { workDate: { ...(filter.from ? { gte: day(filter.from) } : {}), ...(filter.to ? { lte: day(filter.to) } : {}) } } : {}),
  };
}

const entryInclude = {
  ticket: { select: { id: true, number: true, subject: true } },
  organization: { select: { id: true, name: true, customerNumber: true } },
  user: { select: { id: true, name: true } },
  serviceType: { select: { id: true, name: true, code: true } },
  contract: { select: { id: true, name: true } },
  exportBatch: { select: { id: true, number: true } },
} satisfies Prisma.TimeEntryInclude;

export async function listTimeEntries(ctx: Ctx, query: { filter: TimeEntryFilter; page?: number; pageSize?: number }) {
  assertCan(ctx, "time.read");
  const user = requireUser(ctx);
  const where = entryWhere(ctx, query.filter);
  const page = query.page ?? 1;
  const pageSize = query.pageSize ?? 100;
  const [total, sums, rows] = await Promise.all([
    prisma.timeEntry.count({ where }),
    prisma.timeEntry.aggregate({ where, _sum: { durationMinutes: true, billableMinutes: true, amountCents: true } }),
    prisma.timeEntry.findMany({ where, include: entryInclude, orderBy: [{ workDate: "desc" }, { createdAt: "desc" }], skip: (page - 1) * pageSize, take: pageSize }),
  ]);
  return {
    total,
    page,
    pageSize,
    totals: { durationMinutes: sums._sum.durationMinutes ?? 0, billableMinutes: sums._sum.billableMinutes ?? 0, amountCents: sums._sum.amountCents ?? 0 },
    items: rows.map((e) => ({
      id: e.id,
      ticket: e.ticket,
      organization: e.organization,
      user: e.user,
      serviceType: e.serviceType,
      contract: e.contract,
      workDate: e.workDate.toISOString().slice(0, 10),
      durationMinutes: e.durationMinutes,
      billableMinutes: e.billableMinutes,
      billable: e.billable,
      description: e.description,
      hourlyRateCents: e.hourlyRateCents,
      amountCents: e.amountCents,
      status: e.status,
      source: e.source,
      exportBatch: e.exportBatch,
      canEdit: e.status === "DRAFT" && (e.userId === user.id || can(ctx, "time.approveAny")),
      canApprove: e.status !== "EXPORTED" && (e.userId === user.id || can(ctx, "time.approveAny")),
      createdAt: e.createdAt,
    })),
  };
}
export type TimeEntryList = Awaited<ReturnType<typeof listTimeEntries>>;
export type TimeEntryItem = TimeEntryList["items"][number];

// ───────────────────────────── Timer ─────────────────────────────

function elapsedSeconds(timer: { state: string; accumulatedSeconds: number; lastResumedAt: Date | null }, now: Date): number {
  const running = timer.state === "RUNNING" && timer.lastResumedAt ? Math.max(0, Math.floor((now.getTime() - timer.lastResumedAt.getTime()) / 1000)) : 0;
  return timer.accumulatedSeconds + running;
}

async function pauseRunning(tx: Tx, userId: string, now: Date, exceptTimerId?: string) {
  const running = await tx.timer.findMany({ where: { userId, state: "RUNNING", ...(exceptTimerId ? { id: { not: exceptTimerId } } : {}) } });
  for (const timer of running) {
    await tx.timer.update({ where: { id: timer.id }, data: { state: "PAUSED", accumulatedSeconds: elapsedSeconds(timer, now), lastResumedAt: null } });
  }
}

export async function listTimers(ctx: Ctx, now = new Date()) {
  const user = requireUser(ctx);
  const timers = await prisma.timer.findMany({
    where: { userId: user.id, ticket: { is: orgScopeWhere(ctx) } },
    include: { ticket: { select: { id: true, number: true, subject: true } } },
    orderBy: { createdAt: "asc" },
  });
  return {
    serverNow: now,
    timers: timers.map((t) => ({ id: t.id, ticket: t.ticket, state: t.state, startedAt: t.startedAt, elapsedSeconds: elapsedSeconds(t, now) })),
  };
}
export type TimerList = Awaited<ReturnType<typeof listTimers>>;

/** Startet (oder setzt fort) den Timer für ein Ticket. Ein anderer laufender Timer des Benutzers wird pausiert. */
export async function startTimer(ctx: Ctx, ref: string, now = new Date()) {
  assertCan(ctx, "time.write");
  const user = requireUser(ctx);
  return inTransaction(prisma, async (tx) => {
    const ticket = await tx.ticket.findFirst({ where: { AND: [ticketRef(ref), orgScopeWhere(ctx)] }, select: { id: true, number: true, deletedAt: true } });
    if (!ticket) throw new NotFoundError("Ticket");
    assertNotInTrash(ticket);
    const existing = await tx.timer.findUnique({ where: { userId_ticketId: { userId: user.id, ticketId: ticket.id } } });
    await pauseRunning(tx, user.id, now, existing?.id);
    if (existing) {
      if (existing.state === "RUNNING") return { id: existing.id };
      await tx.timer.update({ where: { id: existing.id }, data: { state: "RUNNING", lastResumedAt: now } });
      return { id: existing.id };
    }
    const timer = await tx.timer.create({ data: { userId: user.id, ticketId: ticket.id, state: "RUNNING", startedAt: now, lastResumedAt: now } });
    return { id: timer.id };
  });
}

async function loadOwnTimer(tx: Tx, ctx: Ctx, timerId: string) {
  const user = requireUser(ctx);
  const timer = await tx.timer.findFirst({ where: { id: timerId, userId: user.id } });
  if (!timer) throw new NotFoundError("Timer");
  return timer;
}

export async function pauseTimer(ctx: Ctx, timerId: string, now = new Date()) {
  await inTransaction(prisma, async (tx) => {
    const timer = await loadOwnTimer(tx, ctx, timerId);
    if (timer.state !== "RUNNING") return;
    await tx.timer.update({ where: { id: timer.id }, data: { state: "PAUSED", accumulatedSeconds: elapsedSeconds(timer, now), lastResumedAt: null } });
  });
}

export async function discardTimer(ctx: Ctx, timerId: string) {
  await inTransaction(prisma, async (tx) => {
    const timer = await loadOwnTimer(tx, ctx, timerId);
    await tx.timer.delete({ where: { id: timer.id } });
  });
}

/** Stoppt den Timer und erzeugt daraus eine vom Mitarbeiter bestätigte Zeitbuchung. */
export async function stopTimer(ctx: Ctx, timerId: string, input: StopData, now = new Date()) {
  assertCan(ctx, "time.write");
  return inTransaction(prisma, async (tx) => {
    const timer = await loadOwnTimer(tx, ctx, timerId);
    const measuredMinutes = Math.max(1, Math.ceil(elapsedSeconds(timer, now) / 60));
    const entry = await insertEntry(tx, ctx, {
      ticketId: timer.ticketId,
      serviceTypeId: input.serviceTypeId,
      description: input.description,
      billable: input.billable,
      durationMinutes: input.durationMinutes ?? measuredMinutes,
      // Kalendertag in Ortszeit: Eine Buchung um 00:30 Uhr gehört zum neuen Tag (und ggf. zur neuen Abrechnungsperiode).
      workDate: businessDay(now),
      source: "TIMER",
      startedAt: timer.startedAt,
      endedAt: now,
    });
    await tx.timer.delete({ where: { id: timer.id } });
    return { id: entry.id, measuredMinutes };
  });
}

// ───────────────────────────── Abrechnungsexport ─────────────────────────────

const CSV_HEADER = [
  "Export-Nr", "Buchungs-ID", "Datum", "Kundennummer", "Kunde", "Vertrag", "Ticket", "Betreff", "Mitarbeiter",
  "Leistungsart", "Leistungscode", "Beschreibung", "Dauer (Min)", "Abrechenbar (Min)", "Stunden", "Stundensatz (EUR)", "Betrag (EUR)",
  "Im Kontingent (Min)", "Über Kontingent (Min)", "Betrag über Kontingent (EUR)",
];

/**
 * Ermittelt je Buchung, wie viele abrechenbare Minuten das Supportkontingent des Vertrags deckt.
 * Regel: Innerhalb einer Kontingentperiode zehren alle abrechenbaren Buchungen des Vertrags das Kontingent
 * in zeitlicher Reihenfolge auf (Buchungsdatum, dann Erfassungszeitpunkt) – unabhängig von ihrem Status.
 * Buchungen ohne Vertrag oder ohne Kontingent sind vollständig „über Kontingent“.
 */
async function quotaCoverage(tx: Tx, entries: { id: string; contractId: string | null; workDate: Date }[]): Promise<Map<string, number>> {
  const covered = new Map<string, number>();
  const contractIds = [...new Set(entries.map((e) => e.contractId).filter((id): id is string => id !== null))];
  for (const contractId of contractIds) {
    const contract = await tx.supportContract.findUnique({ where: { id: contractId }, select: { includedMinutes: true, quotaPeriod: true, validFrom: true, validTo: true } });
    if (!contract || contract.includedMinutes === null) continue;
    const periods = new Map<string, { start: Date; end: Date }>();
    for (const entry of entries.filter((e) => e.contractId === contractId)) {
      const range = quotaPeriodRange(contract.quotaPeriod, entry.workDate, contract);
      if (range) periods.set(range.start.toISOString(), range);
    }
    for (const range of periods.values()) {
      const inPeriod = await tx.timeEntry.findMany({
        where: { contractId, billable: true, workDate: { gte: range.start, lt: range.end } },
        orderBy: [{ workDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
        select: { id: true, billableMinutes: true },
      });
      let remaining = contract.includedMinutes;
      for (const e of inPeriod) {
        const part = Math.min(remaining, e.billableMinutes);
        remaining -= part;
        covered.set(e.id, part);
      }
    }
  }
  return covered;
}

/**
 * Exportiert alle freigegebenen, abrechenbaren und noch nicht exportierten Buchungen als CSV.
 * Der Export wird als unveränderlicher Stapel mit Prüfsumme gespeichert; die Buchungen sind danach gesperrt.
 */
export async function exportBillableEntries(ctx: Ctx, input: ExportData) {
  assertCan(ctx, "time.export");
  return inTransaction(prisma, async (tx) => {
    const selection: Prisma.TimeEntryWhereInput = { ...entryWhere(ctx, { from: input.from, to: input.to, organizationId: input.organizationId }), status: "APPROVED", billable: true };
    if ((await tx.timeEntry.count({ where: selection })) === 0) {
      throw new ValidationError("Es gibt keine freigegebenen, abrechenbaren Buchungen für diesen Export.");
    }
    const batch = await tx.exportBatch.create({
      data: { createdById: ctx.user?.id ?? null, entryCount: 0, totalBillableMinutes: 0, totalAmountCents: 0, filter: input as Prisma.InputJsonValue, csv: "", csvSha256: "" },
    });

    // Zuerst sperren, dann lesen: Die Buchungen werden atomar in den Status „Exportiert“ überführt.
    // Die CSV-Datei entsteht anschließend aus genau diesen gesperrten Zeilen – eine parallele Änderung
    // (Freigabe zurücknehmen, zweiter Export) kann den Inhalt nicht mehr vom Export abweichen lassen.
    await tx.timeEntry.updateMany({ where: selection, data: { status: "EXPORTED", exportBatchId: batch.id } });
    const entries = await tx.timeEntry.findMany({
      where: { exportBatchId: batch.id },
      include: entryInclude,
      orderBy: [{ organization: { name: "asc" } }, { workDate: "asc" }, { createdAt: "asc" }],
    });
    if (entries.length === 0) throw new ConflictError("Die Buchungen wurden zwischenzeitlich geändert. Bitte den Export erneut starten.");

    const totalBillableMinutes = entries.reduce((sum, e) => sum + e.billableMinutes, 0);
    const totalAmountCents = entries.reduce((sum, e) => sum + e.amountCents, 0);
    const covered = await quotaCoverage(tx, entries);
    const csv = toCsv(
      CSV_HEADER,
      entries.map((e) => {
        const inQuota = covered.get(e.id) ?? 0;
        const beyond = e.billableMinutes - inQuota;
        return [
          batch.number,
          e.id,
          e.workDate.toISOString().slice(0, 10),
          e.organization.customerNumber,
          e.organization.name,
          e.contract?.name,
          e.ticket.number,
          e.ticket.subject,
          e.user.name,
          e.serviceType.name,
          e.serviceType.code,
          e.description,
          e.durationMinutes,
          e.billableMinutes,
          // Vier Nachkommastellen, damit sich Stunden × Satz = Betrag nachrechnen lässt (10 min = 0,1667 h).
          decimal(e.billableMinutes / 60, 4),
          decimal(e.hourlyRateCents / 100),
          decimal(e.amountCents / 100),
          inQuota,
          beyond,
          decimal(amountCents(beyond, e.hourlyRateCents) / 100),
        ];
      }),
    );
    // Einmaliges Befüllen des Stapels; danach sperrt ihn ein Datenbank-Trigger.
    await tx.exportBatch.update({
      where: { id: batch.id },
      data: { entryCount: entries.length, totalBillableMinutes, totalAmountCents, csv, csvSha256: createHash("sha256").update(csv).digest("hex") },
    });
    for (const ticketId of new Set(entries.map((e) => e.ticketId))) await recomputeBillingStatus(tx, ticketId);
    await audit(tx, ctx, {
      action: "export.create",
      entityType: "export_batch",
      entityId: batch.id,
      metadata: { number: batch.number, entryCount: entries.length, totalBillableMinutes, totalAmountCents },
    });
    return { id: batch.id, number: batch.number, entryCount: entries.length, totalBillableMinutes, totalAmountCents };
  });
}

export async function listExportBatches(ctx: Ctx) {
  assertCan(ctx, "time.export");
  const batches = await prisma.exportBatch.findMany({
    orderBy: { number: "desc" },
    take: 100,
    select: { id: true, number: true, createdAt: true, entryCount: true, totalBillableMinutes: true, totalAmountCents: true, csvSha256: true, createdBy: { select: { name: true } } },
  });
  return batches;
}
export type ExportBatchItem = Awaited<ReturnType<typeof listExportBatches>>[number];

export async function getExportCsv(ctx: Ctx, id: string) {
  assertCan(ctx, "time.export");
  const batch = await prisma.exportBatch.findUnique({ where: { id }, select: { number: true, csv: true, csvSha256: true } });
  if (!batch) throw new NotFoundError("Export");
  // Abrechnungsdaten verlassen das System: jeder Abruf wird protokolliert.
  await audit(prisma, ctx, { action: "export.download", entityType: "export_batch", entityId: id, metadata: { number: batch.number } });
  return batch;
}
