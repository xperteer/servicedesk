import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";
import { POST as createTicketRoute } from "@/app/api/v1/tickets/route";
import { prisma } from "@/lib/db";
import { parseEnv, resetEnvCache } from "@/lib/env";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { sanitizeFileName, uploadAttachment } from "@/modules/attachments/service";
import { createSession, resolveSession, SESSION_COOKIE } from "@/modules/auth/session";
import { deleteSlaPolicy, getMeta, saveSlaPolicy } from "@/modules/catalog/service";
import { createContract } from "@/modules/contracts/service";
import { listNotifications } from "@/modules/notifications/service";
import { contractSchema } from "@/modules/organizations/schemas";
import { createOrganization, getOrganization, listContactsForOrganization, listOrganizations, updateOrganization } from "@/modules/organizations/service";
import { createCommentSchema, createTicketSchema } from "@/modules/tickets/schemas";
import { addComment, createTicket, getTicket, getTimeline, linkTickets, listTickets, unlinkTickets, updateTicket } from "@/modules/tickets/service";
import { createView, listViews } from "@/modules/tickets/views";
import { createTimeEntry, exportBillableEntries, getExportCsv, listTimeEntries, setApproval, startTimer, stopTimer, updateTimeEntry } from "@/modules/time/service";
import { updateUser } from "@/modules/users/service";
import { processDueDates, processFollowUps } from "@/worker/jobs";
import { html, seedFixtures, SLA_TARGETS, type Fixtures } from "./helpers";

/**
 * Regressionstests zu den Befunden der unabhängigen Sicherheits- und Funktionsprüfung.
 */
let f: Fixtures;
const ticketIn = (organizationId: string, overrides: object = {}) => createTicketSchema.parse({ subject: "Prüfticket", descriptionHtml: html("Inhalt"), organizationId, ...overrides });
const note = (text: string) => createCommentSchema.parse({ kind: "INTERNAL_NOTE", bodyHtml: html(text) });
const contract = (overrides: object = {}) => contractSchema.parse({ name: "Vertrag", validFrom: "2020-01-01", hourlyRateCents: 10000, ...overrides });

beforeEach(async () => {
  f = await seedFixtures();
});

describe("Kundentrennung: Seitenkanäle", () => {
  it("Benachrichtigungen und Zuweisungen enden, wenn der Kundenzugriff entzogen wird", async () => {
    const t = await createTicket(f.adminCtx, ticketIn(f.orgB.id, { subject: "Beta: vertraulich", assigneeId: f.agent.id }));
    await updateTicket(f.adminCtx, t.id, { followUpAt: "2030-01-10T08:00:00Z", followUpNote: "Kunde wegen Kündigung anrufen" });
    await processFollowUps(new Date("2030-01-11T08:00:00Z"));
    expect((await listNotifications(f.agentCtx)).items).toHaveLength(1);

    // Der Agent wird auf Kunde A beschränkt.
    await updateUser(f.adminCtx, f.agent.id, { restrictedToOrganizations: true, organizationIds: [f.orgA.id] });
    const session = await resolveSession((await createSession({ userId: f.agent.id, authMethod: "DEV" })).token);
    const restrictedCtx = { actorType: "USER" as const, user: session!.user, scope: session!.scope };

    const after = await listNotifications(restrictedCtx);
    expect(after.items).toEqual([]);
    expect(after.unread).toBe(0);
    // Die Zuweisung wurde aufgehoben; künftige Meldungen gehen an Administratoren.
    expect((await getTicket(f.adminCtx, t.id)).assignee).toBeNull();
    await updateTicket(f.adminCtx, t.id, { followUpAt: "2030-02-10T08:00:00Z" });
    await processFollowUps(new Date("2030-02-11T08:00:00Z"));
    expect(await prisma.notification.count({ where: { userId: f.agent.id, createdAt: { gt: new Date(Date.now() - 2000) }, body: null } })).toBe(0);
    expect(await prisma.notification.count({ where: { userId: f.admin.id } })).toBeGreaterThan(0);
  });

  it("Verknüpfungen zu fremden Kunden erscheinen nicht im Verlauf und lassen sich nicht entfernen", async () => {
    const a = await createTicket(f.adminCtx, ticketIn(f.orgA.id));
    const b = await createTicket(f.adminCtx, ticketIn(f.orgB.id, { subject: "Beta geheim" }));
    const link = await linkTickets(f.adminCtx, a.id, b.id, "RELATES_TO");

    const events = (await getTimeline(f.restrictedCtx, a.id)).events;
    // Nur die Inhalte prüfen: Zufällige Kennungen (cuid) der Ereignisse können die Ticketnummer als Ziffernfolge enthalten.
    const contents = JSON.stringify(events.map((e) => ({ action: e.action, metadata: e.metadata, changes: e.changes })));
    expect(events.some((e) => e.action === "ticket.link")).toBe(false);
    expect(contents).not.toContain(String(b.number));
    expect(contents).not.toContain(b.id);
    expect(contents).not.toContain("Beta geheim");
    expect((await getTimeline(f.adminCtx, a.id)).events.some((e) => e.action === "ticket.link")).toBe(true);

    await expect(unlinkTickets(f.restrictedCtx, a.id, link.id)).rejects.toBeInstanceOf(NotFoundError);
    expect(await prisma.ticketLink.count()).toBe(1);
  });

  it("Stammdaten: Tags, E-Mail-Adressen und gemeinsame Ansichten fremder Kunden bleiben verborgen", async () => {
    await createTicket(f.adminCtx, ticketIn(f.orgA.id, { tags: ["alpha-thema"] }));
    await createTicket(f.adminCtx, ticketIn(f.orgB.id, { tags: ["beta-neptun-migration"] }));
    await createView(f.adminCtx, { name: "Beta Logistik – Eskalationen", shared: true, filter: { organizationId: [f.orgB.id] } });
    await createView(f.adminCtx, { name: "Alpha – offen", shared: true, filter: { organizationId: [f.orgA.id] } });

    const meta = await getMeta(f.restrictedCtx);
    expect(meta.tags).toEqual(["alpha-thema"]);
    expect(meta.users.every((u) => u.email === "")).toBe(true);
    expect(meta.organizations.map((o) => o.id)).toEqual([f.orgA.id]);
    expect((await getMeta(f.adminCtx)).tags).toEqual(["alpha-thema", "beta-neptun-migration"]);

    const names = (await listViews(f.restrictedCtx)).map((v) => v.name);
    expect(names).toContain("Alpha – offen");
    expect(names).not.toContain("Beta Logistik – Eskalationen");
  });

  it("eingeschränkte Benutzer legen keine Kunden an und ändern keine Kundennummern (kein Existenz-Orakel)", async () => {
    await expect(createOrganization(f.restrictedCtx, { name: "Neu", customerNumber: "K10002" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateOrganization(f.restrictedCtx, f.orgA.id, { customerNumber: "K10002" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateOrganization(f.restrictedCtx, f.orgA.id, { domains: ["beta.example"] })).rejects.toBeInstanceOf(ForbiddenError);
    // Unkritische Felder bleiben änderbar.
    await expect(updateOrganization(f.restrictedCtx, f.orgA.id, { phone: "+49 211 1", customerNumber: "K10001" })).resolves.toBeTruthy();
  });

  it("Folgetickets verlangen denselben Kunden – auch bei Zugriff auf mehrere Kunden", async () => {
    const origin = await createTicket(f.adminCtx, ticketIn(f.orgB.id));
    const both = { ...f.restrictedCtx, scope: { kind: "restricted" as const, organizationIds: [f.orgA.id, f.orgB.id] } };
    await expect(createTicket(both, ticketIn(f.orgA.id, { followUpOfTicketId: origin.id }))).rejects.toBeInstanceOf(ValidationError);
    await expect(createTicket(both, ticketIn(f.orgB.id, { followUpOfTicketId: origin.id }))).resolves.toBeTruthy();
  });
});

describe("Transaktionen", () => {
  it("ein fehlgeschlagener Vorgang hinterlässt nichts: Nachricht, Audit und Ereignis werden gemeinsam zurückgerollt", async () => {
    // Regression: `inTransaction(prisma, …)` öffnete wegen des Lazy-Proxys keine Transaktion – eine Nachricht blieb
    // gespeichert, obwohl der Aufruf mit einem Fehler endete.
    const t = await createTicket(f.agentCtx, ticketIn(f.orgA.id));
    const foreign = await uploadAttachment(f.adminCtx, { ticketRef: t.id, fileName: "fremd.txt", data: Buffer.from("x") });
    const before = { comments: await prisma.comment.count(), audit: await prisma.auditLog.count(), outbox: await prisma.outboxEvent.count(), search: await prisma.searchDocument.count() };
    await expect(addComment(f.agentCtx, t.id, createCommentSchema.parse({ kind: "PUBLIC_REPLY", bodyHtml: html("mit fremdem Anhang"), attachmentIds: [foreign.id] }))).rejects.toBeInstanceOf(ValidationError);
    expect({ comments: await prisma.comment.count(), audit: await prisma.auditLog.count(), outbox: await prisma.outboxEvent.count(), search: await prisma.searchDocument.count() }).toEqual(before);
    expect((await getTicket(f.agentCtx, t.id)).lastAgentReplyAt).toBeNull();

    // Auch beim Anlegen: Ein ungültiges Ursprungsticket lässt kein halbes Ticket zurück.
    const tickets = await prisma.ticket.count();
    await expect(createTicket(f.agentCtx, ticketIn(f.orgA.id, { followUpOfTicketId: "gibt-es-nicht" }))).rejects.toBeInstanceOf(ValidationError);
    expect(await prisma.ticket.count()).toBe(tickets);
  });
});

describe("Abrechnung: Integrität", () => {
  it("Agenten können den Abrechnungssatz nicht über die Kundenstammdaten ändern", async () => {
    await expect(updateOrganization(f.agentCtx, f.orgA.id, { defaultHourlyRateCents: 1 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(createOrganization(f.agentCtx, { name: "Neu GmbH", defaultHourlyRateCents: 1 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(createOrganization(f.agentCtx, { name: "Neu GmbH" })).resolves.toBeTruthy();
    await expect(updateOrganization(f.adminCtx, f.orgA.id, { defaultHourlyRateCents: 9900 })).resolves.toBeTruthy();
  });

  it("abrechenbare Zeit ohne hinterlegten Stundensatz wird abgelehnt statt mit 0 € gebucht", async () => {
    const t = await createTicket(f.agentCtx, ticketIn(f.orgB.id)); // Kunde B: kein Vertrag, kein Standardsatz
    const input = { ticketId: t.id, serviceTypeId: f.internal.id, workDate: "2026-10-12", durationMinutes: 60, description: "Ohne Satz" };
    await expect(createTimeEntry(f.agentCtx, { ...input, billable: true })).rejects.toThrow(/kein Stundensatz/);
    await expect(createTimeEntry(f.agentCtx, { ...input, billable: false })).resolves.toBeTruthy();
  });

  it("eine Freigabe durch den Administrator kann der Agent nicht zurücknehmen", async () => {
    const t = await createTicket(f.agentCtx, ticketIn(f.orgA.id));
    const { id } = await createTimeEntry(f.agentCtx, { ticketId: t.id, serviceTypeId: f.support.id, workDate: "2026-10-12", durationMinutes: 60, description: "Analyse" });
    await setApproval(f.adminCtx, [id], true);
    await expect(setApproval(f.agentCtx, [id], false)).rejects.toBeInstanceOf(ForbiddenError);
    // Eigene Freigaben darf der Agent zurücknehmen.
    const own = await createTimeEntry(f.agentCtx, { ticketId: t.id, serviceTypeId: f.support.id, workDate: "2026-10-12", durationMinutes: 30, description: "Nacharbeit" });
    await setApproval(f.agentCtx, [own.id], true);
    await expect(setApproval(f.agentCtx, [own.id], false)).resolves.toEqual({ changed: 1 });
  });

  it("das Ändern eines Entwurfs behält den Stundensatz vom Buchungszeitpunkt", async () => {
    const t = await createTicket(f.agentCtx, ticketIn(f.orgA.id));
    const { id } = await createTimeEntry(f.agentCtx, { ticketId: t.id, serviceTypeId: f.support.id, workDate: "2026-10-12", durationMinutes: 60, description: "Analyse" });
    await prisma.supportContract.update({ where: { id: f.contractA.id }, data: { hourlyRateCents: 20000, roundingIncrementMinutes: 30, minimumMinutes: 120 } });

    await updateTimeEntry(f.agentCtx, id, { description: "Analyse und Dokumentation" });
    const afterText = (await listTimeEntries(f.agentCtx, { filter: { ticketId: String(t.number) } })).items[0]!;
    expect(afterText).toMatchObject({ hourlyRateCents: 13000, billableMinutes: 60, amountCents: 13000, description: "Analyse und Dokumentation" });

    // Geänderte Dauer: neue Rundung, aber weiterhin der festgehaltene Satz.
    await updateTimeEntry(f.agentCtx, id, { durationMinutes: 61 });
    const afterDuration = (await listTimeEntries(f.agentCtx, { filter: { ticketId: t.id } })).items[0]!;
    expect(afterDuration).toMatchObject({ hourlyRateCents: 13000, billableMinutes: 120, amountCents: 26000 });

    // Wechsel der Leistungsart ermittelt den Satz neu (vertraglicher Satz für Entwicklung).
    await updateTimeEntry(f.agentCtx, id, { serviceTypeId: f.development.id });
    expect((await listTimeEntries(f.agentCtx, { filter: { ticketId: t.id } })).items[0]!.hourlyRateCents).toBe(15000);
  });

  it("Timer-Buchungen erhalten das Datum in Ortszeit, nicht in UTC", async () => {
    const t = await createTicket(f.agentCtx, ticketIn(f.orgA.id));
    const timer = await startTimer(f.agentCtx, t.id, new Date("2026-10-13T21:30:00Z"));
    // 13.10. 22:30 UTC = 14.10. 00:30 Uhr in Berlin
    await stopTimer(f.agentCtx, timer.id, { serviceTypeId: f.support.id, description: "Nachteinsatz" }, new Date("2026-10-13T22:30:00Z"));
    expect((await listTimeEntries(f.agentCtx, { filter: { ticketId: t.id } })).items[0]!.workDate).toBe("2026-10-14");
  });

  it("der Export weist aus, was das Kontingent deckt und was darüber hinausgeht", async () => {
    await prisma.supportContract.update({ where: { id: f.contractA.id }, data: { includedMinutes: 90 } }); // 1,5 h je Monat
    const t = await createTicket(f.agentCtx, ticketIn(f.orgA.id));
    const book = (workDate: string, durationMinutes: number, description: string) => createTimeEntry(f.agentCtx, { ticketId: t.id, serviceTypeId: f.support.id, workDate, durationMinutes, description });
    const first = await book("2026-10-05", 60, "Erste Buchung");
    const draft = await book("2026-10-06", 15, "Entwurf zählt mit");
    const second = await book("2026-10-07", 60, "Zweite Buchung");
    const nextMonth = await book("2026-11-02", 30, "Neuer Monat");
    await setApproval(f.agentCtx, [first.id, second.id, nextMonth.id], true);

    const batch = await exportBillableEntries(f.adminCtx, {});
    const lines = (await getExportCsv(f.adminCtx, batch.id)).csv.trim().split("\r\n");
    const row = (text: string) => lines.find((l) => l.includes(text))!.split(";").slice(-3);
    // Kontingent 90 min: 60 (erste) + 15 (Entwurf) verbraucht, für die zweite bleiben 15 von 60 min.
    expect(row("Erste Buchung")).toEqual(["60", "0", "0,00"]);
    expect(row("Zweite Buchung")).toEqual(["15", "45", "97,50"]);
    expect(row("Neuer Monat")).toEqual(["30", "0", "0,00"]);
    expect(lines.some((l) => l.includes("Entwurf zählt mit"))).toBe(false);
    expect(draft.id).toBeTruthy();
  });

  it("Exporte und Audit-Log sind auch per Direktzugriff nicht veränderbar", async () => {
    const t = await createTicket(f.agentCtx, ticketIn(f.orgA.id));
    const { id } = await createTimeEntry(f.agentCtx, { ticketId: t.id, serviceTypeId: f.support.id, workDate: "2026-10-12", durationMinutes: 60, description: "Analyse" });
    await setApproval(f.agentCtx, [id], true);
    const batch = await exportBillableEntries(f.adminCtx, {});
    await expect(prisma.exportBatch.update({ where: { id: batch.id }, data: { totalAmountCents: 1 } })).rejects.toThrow(/Abrechnungsexporte/);
    await expect(prisma.exportBatch.delete({ where: { id: batch.id } })).rejects.toThrow();
    await expect(prisma.auditLog.deleteMany({})).rejects.toThrow(/Audit-Log/);
    // Ein zweiter Export findet nichts mehr vor.
    await expect(exportBillableEntries(f.adminCtx, {})).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("Supportverträge: Laufzeit", () => {
  it("abgelaufene und künftige Verträge werden weder vorgeschlagen noch zugeordnet", async () => {
    const expired = await createContract(f.adminCtx, f.orgB.id, contract({ name: "Abgelaufen", validTo: "2021-12-31", isDefault: true }));
    const future = await createContract(f.adminCtx, f.orgB.id, contract({ name: "Künftig", validFrom: "2099-01-01" }));
    const running = await createContract(f.adminCtx, f.orgB.id, contract({ name: "Laufend" }));

    const options = await listContactsForOrganization(f.agentCtx, f.orgB.id);
    expect(options.contracts.map((c) => c.id)).toEqual([running.id]);
    expect((await getOrganization(f.adminCtx, f.orgB.id)).contracts.map((c) => [c.name, c.isCurrent]).sort()).toEqual([["Abgelaufen", false], ["Künftig", false], ["Laufend", true]]);

    // Abgelaufener Standardvertrag wird nicht automatisch verwendet.
    const t = await createTicket(f.agentCtx, ticketIn(f.orgB.id));
    expect((await getTicket(f.agentCtx, t.id)).contract).toBeNull();
    await expect(createTicket(f.agentCtx, ticketIn(f.orgB.id, { contractId: expired.id }))).rejects.toThrow(/außerhalb seiner Laufzeit/);
    await expect(updateTicket(f.agentCtx, t.id, { contractId: future.id })).rejects.toThrow(/außerhalb seiner Laufzeit/);
    await expect(updateTicket(f.agentCtx, t.id, { contractId: running.id })).resolves.toMatchObject({ changed: ["contractId"] });
  });
});

describe("Tickets: Detailkorrekturen", () => {
  it("Zähler gespeicherter Ansichten stimmen auch mit Suchbegriff mit der Liste überein", async () => {
    const t = await createTicket(f.agentCtx, ticketIn(f.orgA.id));
    await addComment(f.agentCtx, t.id, note("Stichwort GEHEIMWORT nur in der Notiz"));
    const view = await createView(f.agentCtx, { name: "Mit Suchbegriff", filter: { q: "GEHEIMWORT" } });
    const count = (await listViews(f.agentCtx)).find((v) => v.id === view.id)!.count;
    expect(count).toBe(1);
    expect((await listTickets(f.agentCtx, { filter: { q: "GEHEIMWORT" } })).total).toBe(count);
  });

  it("protokolliert beim Lösen keine falsche Zuweisung", async () => {
    const t = await createTicket(f.adminCtx, ticketIn(f.orgA.id, { assigneeId: f.agent.id }));
    await updateTicket(f.adminCtx, t.id, { status: "SOLVED", assigneeId: null });
    const event = (await getTimeline(f.adminCtx, t.id)).events.filter((e) => e.action === "ticket.update").at(-1)!;
    expect(event.changes?.assigneeId).toEqual({ from: "Ben Agent", to: "Ada Admin" });
  });

  it("„SLA gefährdet“ in der Liste entspricht dem angezeigten Zustand", async () => {
    // HIGH: Reaktion 2 h, Lösung 8 h (Geschäftszeit). Erstellt Mo 08:00 Ortszeit.
    const created = new Date("2030-10-14T06:00:00Z");
    const t = await createTicket(f.agentCtx, ticketIn(f.orgA.id, { priority: "HIGH" }), created);
    expect(SLA_TARGETS.HIGH).toEqual({ firstResponseMinutes: 120, resolutionMinutes: 480 });
    await addComment(f.agentCtx, t.id, createCommentSchema.parse({ kind: "PUBLIC_REPLY", bodyHtml: html("Antwort") }), new Date("2030-10-14T06:30:00Z"));
    // Der Zustand wird mit der aktuellen Systemzeit berechnet: die Fristen liegen 2030, also „ok“ und nicht gefährdet.
    const item = (await listTickets(f.agentCtx, { filter: {} })).items.find((i) => i.id === t.id)!;
    expect(item.sla.state).toBe("ok");
    expect((await listTickets(f.agentCtx, { filter: { sla: "atRisk" } })).total).toBe(0);
    expect((await listTickets(f.agentCtx, { filter: { sla: "breached" } })).total).toBe(0);
  });

  it("Fälligkeit: Filter und einmalige Benachrichtigung", async () => {
    const t = await createTicket(f.agentCtx, ticketIn(f.orgA.id, { assigneeId: f.agent.id, dueAt: "2020-01-01T08:00:00Z" }));
    const later = await createTicket(f.agentCtx, ticketIn(f.orgA.id, { dueAt: new Date(Date.now() + 3 * 86_400_000).toISOString() }));
    expect((await listTickets(f.agentCtx, { filter: { due: "overdue" } })).items.map((i) => i.id)).toEqual([t.id]);
    expect((await listTickets(f.agentCtx, { filter: { due: "upcoming" } })).items.map((i) => i.id)).toEqual([later.id]);
    expect(await processDueDates()).toBe(1);
    expect(await processDueDates()).toBe(0);
    expect((await listNotifications(f.agentCtx)).items.map((n) => n.type)).toContain("DUE_DATE_REACHED");
  });

  it("Kundensuche findet auch Vornamen von Ansprechpartnern", async () => {
    expect((await listOrganizations(f.agentCtx, { q: "Anna" })).map((o) => o.id)).toEqual([f.orgA.id]);
  });

  it("Anhänge lassen sich nicht an fremde Nachrichten hängen – auch nicht vom Ersteller des Tickets", async () => {
    const t = await createTicket(f.agentCtx, ticketIn(f.orgA.id));
    const reply = await addComment(f.adminCtx, t.id, createCommentSchema.parse({ kind: "PUBLIC_REPLY", bodyHtml: html("Antwort des Administrators") }));
    await expect(uploadAttachment(f.agentCtx, { ticketRef: t.id, commentId: reply.id, fileName: "untergeschoben.txt", data: Buffer.from("x") })).rejects.toBeInstanceOf(ForbiddenError);
    expect(sanitizeFileName("Rechnung‮gpj.exe")).toBe("Rechnunggpj.exe");
  });
});

describe("SLA-Richtlinien", () => {
  const policyInput = (overrides: object = {}) => ({
    name: "Standard",
    isDefault: true,
    timezone: "Europe/Berlin",
    workdays: [1, 2, 3, 4, 5],
    dayStartMinutes: 480,
    dayEndMinutes: 1020,
    targets: [{ priority: "NORMAL" as const, firstResponseMinutes: 60, resolutionMinutes: 120 }],
    ...overrides,
  });

  it("es bleibt immer eine Standard-Richtlinie bestehen; verwendete Richtlinien sind nicht löschbar", async () => {
    await expect(saveSlaPolicy(f.adminCtx, f.sla.id, policyInput({ isDefault: false }))).rejects.toBeInstanceOf(ConflictError);
    const second = await saveSlaPolicy(f.adminCtx, null, policyInput({ name: "Zweite", isDefault: false }));
    await prisma.supportContract.update({ where: { id: f.contractA.id }, data: { slaPolicyId: second.id } });
    await expect(deleteSlaPolicy(f.adminCtx, second.id)).rejects.toThrow(/Supportverträgen/);
    await prisma.supportContract.update({ where: { id: f.contractA.id }, data: { slaPolicyId: null } });
    await prisma.ticket.create({ data: { subject: "x", description: "x", organizationId: f.orgA.id, slaPolicyId: second.id } });
    await expect(deleteSlaPolicy(f.adminCtx, second.id)).rejects.toThrow(/offene/);
  });
});

describe("Anmeldung und Schnittstelle", () => {
  it("Sitzungen enden spätestens an der absoluten Obergrenze", async () => {
    const { token, cookieExpiresAt, expiresAt } = await createSession({ userId: f.agent.id, authMethod: "DEV" });
    expect(cookieExpiresAt.getTime()).toBeGreaterThan(expiresAt.getTime());
    expect(await resolveSession(token)).not.toBeNull();
    // Dauerhaft aktiv, aber vor acht Tagen angelegt (Obergrenze: 7 Tage).
    await prisma.session.updateMany({ data: { createdAt: new Date(Date.now() - 8 * 86_400_000), expiresAt: new Date(Date.now() + 3_600_000) } });
    expect(await resolveSession(token)).toBeNull();
  });

  it("die Entwicklungs-Anmeldung setzt in Produktions-Builds eine lokale Adresse voraus", () => {
    const base = { DATABASE_URL: "postgresql://x", NODE_ENV: "production", APP_ENV: "test", AUTH_DEV_LOGIN: "true" };
    expect(() => parseEnv({ ...base, APP_URL: "https://servicedesk.example.de" })).toThrow(/localhost/);
    expect(parseEnv({ ...base, APP_URL: "http://127.0.0.1:3200" }).devLoginEnabled).toBe(true);
  });

  it("zu große Anfragen werden beim Lesen abgebrochen – auch ohne Content-Length", async () => {
    const { token } = await createSession({ userId: f.agent.id, authMethod: "DEV" });
    const big = JSON.stringify({ subject: "x".repeat(3 * 1024 * 1024) });
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(big));
        controller.close();
      },
    });
    const req = new NextRequest("http://localhost:3000/api/v1/tickets", {
      method: "POST",
      headers: { cookie: `${SESSION_COOKIE}=${token}`, "content-type": "application/json" },
      body: stream,
      duplex: "half",
    });
    const res = await createTicketRoute(req, { params: Promise.resolve({}) });
    expect(res.status).toBe(413);
  });

  it("in Produktion zählt für schreibende Anfragen nur der Ursprung aus APP_URL", async () => {
    const { token } = await createSession({ userId: f.agent.id, authMethod: "DEV" });
    const saved = { ...process.env };
    try {
      Object.assign(process.env, { APP_ENV: "production", AUTH_DEV_LOGIN: "false", APP_URL: "https://servicedesk.example.de", ENTRA_TENANT_ID: "t", ENTRA_CLIENT_ID: "c", ENTRA_CLIENT_SECRET: "s" });
      resetEnvCache();
      const call = (origin: string) =>
        createTicketRoute(
          new NextRequest("http://intern:3000/api/v1/tickets", { method: "POST", headers: { cookie: `${SESSION_COOKIE}=${token}`, origin, host: "intern:3000", "content-type": "application/json" }, body: "{}" }),
          { params: Promise.resolve({}) },
        );
      expect((await call("http://intern:3000")).status).toBe(403); // Host-Header allein genügt nicht
      expect((await call("https://servicedesk.example.de")).status).toBe(400); // erlaubt, scheitert erst an der Validierung
    } finally {
      for (const key of ["APP_ENV", "AUTH_DEV_LOGIN", "APP_URL", "ENTRA_TENANT_ID", "ENTRA_CLIENT_ID", "ENTRA_CLIENT_SECRET"]) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
      resetEnvCache();
    }
  });
});
