import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { ConflictError, ForbiddenError, ValidationError } from "@/lib/errors";
import { getOrganization } from "@/modules/organizations/service";
import { createTicketSchema } from "@/modules/tickets/schemas";
import { createTicket, getTicket, mergeTickets } from "@/modules/tickets/service";
import {
  createTimeEntry,
  deleteTimeEntry,
  discardTimer,
  exportBillableEntries,
  getExportCsv,
  listTimeEntries,
  listTimers,
  pauseTimer,
  setApproval,
  startTimer,
  stopTimer,
  updateTimeEntry,
} from "@/modules/time/service";
import { html, seedFixtures, type Fixtures } from "./helpers";

let f: Fixtures;
let ticket: { id: string; number: number };
let ticketNoContract: { id: string; number: number };

const entry = (overrides: object = {}) => ({ ticketId: ticket.id, serviceTypeId: f.support.id, workDate: "2026-10-12", durationMinutes: 20, description: "Analyse Service-Layer-Fehler", ...overrides });
const billing = async (id: string) => (await getTicket(f.adminCtx, id)).billingStatus;

beforeEach(async () => {
  f = await seedFixtures();
  ticket = await createTicket(f.agentCtx, createTicketSchema.parse({ subject: "Service Layer 401", descriptionHtml: html("Fehler"), organizationId: f.orgA.id }));
  ticketNoContract = await createTicket(f.agentCtx, createTicketSchema.parse({ subject: "Ohne Vertrag", descriptionHtml: html("Fehler"), organizationId: f.orgB.id }));
});

describe("Zeitbuchungen", () => {
  it("rundet nach Vertragsregel und verwendet den Vertragssatz", async () => {
    await createTimeEntry(f.agentCtx, entry()); // 20 min, 15er-Takt aufrunden → 30 min à 130 €/h
    const { items, totals } = await listTimeEntries(f.agentCtx, { filter: { ticketId: ticket.id } });
    expect(items[0]).toMatchObject({ durationMinutes: 20, billableMinutes: 30, hourlyRateCents: 13000, amountCents: 6500, status: "DRAFT", billable: true });
    expect(totals).toEqual({ durationMinutes: 20, billableMinutes: 30, amountCents: 6500 });
  });

  it("wählt den Stundensatz in der richtigen Reihenfolge", async () => {
    // Vertraglicher Satz der Leistungsart schlägt den Vertragsstandard.
    await createTimeEntry(f.agentCtx, entry({ serviceTypeId: f.development.id, durationMinutes: 60 }));
    // Ohne Vertrag: Standardsatz der Leistungsart, keine Rundung.
    await createTimeEntry(f.agentCtx, entry({ ticketId: ticketNoContract.id, durationMinutes: 20 }));
    const all = (await listTimeEntries(f.adminCtx, { filter: {} })).items;
    expect(all.find((e) => e.serviceType.id === f.development.id)).toMatchObject({ hourlyRateCents: 15000, amountCents: 15000 });
    expect(all.find((e) => e.ticket.id === ticketNoContract.id)).toMatchObject({ hourlyRateCents: 12000, billableMinutes: 20, amountCents: 4000 });
  });

  it("nicht abrechenbare Leistungsarten erzeugen keine abrechenbaren Minuten", async () => {
    await createTimeEntry(f.agentCtx, entry({ serviceTypeId: f.internal.id }));
    const { items } = await listTimeEntries(f.agentCtx, { filter: { ticketId: ticket.id } });
    expect(items[0]).toMatchObject({ billable: false, billableMinutes: 0, amountCents: 0 });
    expect(await billing(ticket.id)).toBe("NOT_BILLABLE");
  });

  it("führt den Abrechnungsstatus des Tickets nach", async () => {
    expect(await billing(ticket.id)).toBe("NO_TIME");
    const a = await createTimeEntry(f.agentCtx, entry());
    expect(await billing(ticket.id)).toBe("OPEN");
    await setApproval(f.agentCtx, [a.id], true);
    expect(await billing(ticket.id)).toBe("APPROVED");
    const b = await createTimeEntry(f.agentCtx, entry({ description: "Nacharbeit" }));
    expect(await billing(ticket.id)).toBe("OPEN");
    await deleteTimeEntry(f.agentCtx, b.id);
    expect(await billing(ticket.id)).toBe("APPROVED");
    await setApproval(f.agentCtx, [a.id], false);
    expect(await billing(ticket.id)).toBe("OPEN");
  });

  it("Entwürfe sind änderbar, freigegebene Buchungen nicht", async () => {
    const { id } = await createTimeEntry(f.agentCtx, entry());
    await updateTimeEntry(f.agentCtx, id, { durationMinutes: 50 });
    expect((await listTimeEntries(f.agentCtx, { filter: {} })).items[0]).toMatchObject({ durationMinutes: 50, billableMinutes: 60, amountCents: 13000 });
    await setApproval(f.agentCtx, [id], true);
    await expect(updateTimeEntry(f.agentCtx, id, { durationMinutes: 5 })).rejects.toBeInstanceOf(ConflictError);
    await expect(deleteTimeEntry(f.agentCtx, id)).rejects.toBeInstanceOf(ConflictError);
  });

  it("fremde Buchungen dürfen nur Administratoren ändern oder freigeben", async () => {
    const { id } = await createTimeEntry(f.adminCtx, entry());
    await expect(updateTimeEntry(f.agentCtx, id, { durationMinutes: 5 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setApproval(f.agentCtx, [id], true)).rejects.toBeInstanceOf(ForbiddenError);
    const own = await createTimeEntry(f.agentCtx, entry());
    await expect(setApproval(f.adminCtx, [own.id], true)).resolves.toEqual({ changed: 1 });
  });

  it("zeigt den Kontingentverbrauch am Vertrag", async () => {
    const today = new Date().toISOString().slice(0, 10);
    await createTimeEntry(f.agentCtx, entry({ workDate: today, durationMinutes: 100 })); // → 105 min
    await createTimeEntry(f.agentCtx, entry({ workDate: "2020-01-15", durationMinutes: 60 })); // andere Periode
    const org = await getOrganization(f.adminCtx, f.orgA.id);
    expect(org.contracts[0]!.usage).toMatchObject({ includedMinutes: 600, usedMinutes: 105, remainingMinutes: 495 });
  });
});

describe("Timer", () => {
  const T0 = new Date("2026-10-12T08:00:00Z");
  const plus = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

  it("misst nur explizit gestartete Zeit; ein zweiter Timer pausiert den ersten", async () => {
    const second = await createTicket(f.agentCtx, createTicketSchema.parse({ subject: "Zweites", descriptionHtml: html("x"), organizationId: f.orgA.id }));
    const t1 = await startTimer(f.agentCtx, ticket.id, T0);
    const t2 = await startTimer(f.agentCtx, String(second.number), plus(10));

    const state = await listTimers(f.agentCtx, plus(25));
    expect(state.timers.find((t) => t.id === t1.id)).toMatchObject({ state: "PAUSED", elapsedSeconds: 600 });
    expect(state.timers.find((t) => t.id === t2.id)).toMatchObject({ state: "RUNNING", elapsedSeconds: 900 });

    // Fortsetzen des ersten pausiert den zweiten.
    await startTimer(f.agentCtx, ticket.id, plus(25));
    const later = await listTimers(f.agentCtx, plus(30));
    expect(later.timers.find((t) => t.id === t1.id)).toMatchObject({ state: "RUNNING", elapsedSeconds: 900 });
    expect(later.timers.find((t) => t.id === t2.id)).toMatchObject({ state: "PAUSED", elapsedSeconds: 900 });
    // Timer anderer Benutzer sind nicht sichtbar.
    expect((await listTimers(f.adminCtx)).timers).toEqual([]);
  });

  it("Stoppen erzeugt eine Buchung mit gemessener Dauer, die der Mitarbeiter bestätigt oder korrigiert", async () => {
    const t = await startTimer(f.agentCtx, ticket.id, T0);
    await pauseTimer(f.agentCtx, t.id, plus(12));
    const result = await stopTimer(f.agentCtx, t.id, { serviceTypeId: f.support.id, description: "Fehleranalyse und Korrektur" }, plus(40));
    expect(result.measuredMinutes).toBe(12); // Pausenzeit zählt nicht
    const { items } = await listTimeEntries(f.agentCtx, { filter: { ticketId: ticket.id } });
    expect(items[0]).toMatchObject({ durationMinutes: 12, billableMinutes: 15, source: "TIMER" });
    expect((await listTimers(f.agentCtx)).timers).toEqual([]);

    const t2 = await startTimer(f.agentCtx, ticket.id, T0);
    await stopTimer(f.agentCtx, t2.id, { serviceTypeId: f.support.id, description: "Korrigierte Dauer", durationMinutes: 45 }, plus(60));
    const after = await listTimeEntries(f.agentCtx, { filter: { ticketId: ticket.id } });
    expect(after.items.map((i) => i.durationMinutes).sort()).toEqual([12, 45]);
  });

  it("die Datenbank lässt höchstens einen laufenden Timer je Benutzer zu", async () => {
    await startTimer(f.agentCtx, ticket.id, T0);
    await expect(prisma.timer.create({ data: { userId: f.agent.id, ticketId: ticketNoContract.id, state: "RUNNING", lastResumedAt: T0 } })).rejects.toThrow();
  });

  it("nimmt Timer und Zeitbuchungen beim Zusammenführen mit – auch die anderer Benutzer", async () => {
    const target = await createTicket(f.agentCtx, createTicketSchema.parse({ subject: "Ziel", descriptionHtml: html("x"), organizationId: f.orgA.id }));
    // Agent: Timer auf beiden Tickets (Ziel pausiert mit 5 min, Quelle läuft seit 10 min). Admin: Timer nur auf der Quelle.
    await startTimer(f.agentCtx, target.id, T0);
    await startTimer(f.agentCtx, ticket.id, plus(5));
    const adminTimer = await startTimer(f.adminCtx, ticket.id, plus(7));
    await createTimeEntry(f.agentCtx, entry());

    await mergeTickets(f.agentCtx, ticket.id, target.id, plus(15));

    const mine = await listTimers(f.agentCtx, plus(15));
    expect(mine.timers).toHaveLength(1);
    expect(mine.timers[0]).toMatchObject({ ticket: { id: target.id }, state: "RUNNING", elapsedSeconds: 15 * 60 }); // 5 + 10 Minuten
    const theirs = await listTimers(f.adminCtx, plus(15));
    expect(theirs.timers).toMatchObject([{ id: adminTimer.id, ticket: { id: target.id }, state: "RUNNING", elapsedSeconds: 8 * 60 }]);

    expect(await billing(target.id)).toBe("OPEN");
    expect(await billing(ticket.id)).toBe("NO_TIME");
    await discardTimer(f.adminCtx, adminTimer.id);
  });
});

describe("Abrechnungsexport", () => {
  it("exportiert nur freigegebene, abrechenbare Buchungen und sperrt sie danach", async () => {
    const approved = await createTimeEntry(f.agentCtx, entry({ description: '=HYPERLINK("http://boese.example";"Klick")' }));
    const draft = await createTimeEntry(f.agentCtx, entry({ description: "Noch nicht freigegeben" }));
    const internal = await createTimeEntry(f.agentCtx, entry({ serviceTypeId: f.internal.id, description: "Interne Abstimmung" }));
    await setApproval(f.agentCtx, [approved.id, internal.id], true);

    await expect(exportBillableEntries(f.agentCtx, {})).rejects.toBeInstanceOf(ForbiddenError); // nur Administratoren
    const batch = await exportBillableEntries(f.adminCtx, {});
    expect(batch).toMatchObject({ number: 1, entryCount: 1, totalBillableMinutes: 30, totalAmountCents: 6500 });

    const { csv, csvSha256 } = await getExportCsv(f.adminCtx, batch.id);
    const lines = csv.replace(/^\uFEFF/, "").trim().split("\r\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("Export-Nr;Buchungs-ID;Datum;Kundennummer;Kunde");
    expect(lines[1]).toContain(";K10001;Alpha Maschinenbau GmbH;Wartungsvertrag Alpha;");
    // 20 min → 30 min abrechenbar; vollständig vom Monatskontingent (10 h) gedeckt
    expect(lines[1]).toContain(";20;30;0,5000;130,00;65,00;30;0;0,00");
    expect(lines[1]).toContain(`"'=HYPERLINK(`); // Formel-Injektion entschärft
    expect(csvSha256).toMatch(/^[0-9a-f]{64}$/);
    // Erstellung und jeder Abruf des Exports stehen im Audit-Log.
    const trail = await prisma.auditLog.findMany({ where: { entityType: "export_batch", entityId: batch.id }, orderBy: { at: "asc" } });
    expect(trail.map((a) => [a.action, a.actorUserId])).toEqual([["export.create", f.admin.id], ["export.download", f.admin.id]]);

    const entries = (await listTimeEntries(f.adminCtx, { filter: { ticketId: ticket.id } })).items;
    expect(entries.find((e) => e.id === approved.id)).toMatchObject({ status: "EXPORTED", canEdit: false, canApprove: false });
    expect(entries.find((e) => e.id === draft.id)?.status).toBe("DRAFT");
    expect(await billing(ticket.id)).toBe("OPEN"); // der Entwurf ist noch offen

    // Zweiter Export ohne neue Buchungen ist leer.
    await expect(exportBillableEntries(f.adminCtx, {})).rejects.toBeInstanceOf(ValidationError);
    await expect(setApproval(f.adminCtx, [approved.id], false)).rejects.toBeInstanceOf(ConflictError);
  });

  it("exportierte Buchungen sind auch per Direktzugriff unveränderlich (Trigger)", async () => {
    const { id } = await createTimeEntry(f.agentCtx, entry());
    await setApproval(f.agentCtx, [id], true);
    await exportBillableEntries(f.adminCtx, {});
    await expect(prisma.timeEntry.update({ where: { id }, data: { amountCents: 1 } })).rejects.toThrow(/Exportierte/);
    await expect(prisma.timeEntry.update({ where: { id }, data: { status: "DRAFT", exportBatchId: null } })).rejects.toThrow(/Exportierte/);
    await expect(prisma.timeEntry.delete({ where: { id } })).rejects.toThrow(/Exportierte/);
    expect(await billing(ticket.id)).toBe("EXPORTED");
  });
});

describe("Audit-Log", () => {
  it("Einträge können nicht nachträglich geändert werden", async () => {
    await createTimeEntry(f.agentCtx, entry());
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "time_entry.create" } });
    await expect(prisma.auditLog.update({ where: { id: log.id }, data: { action: "manipuliert" } })).rejects.toThrow(/Audit-Log/);
  });
});
