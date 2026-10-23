import { beforeEach, describe, expect, it } from "vitest";
import { GET as exportRoute } from "@/app/api/v1/reports/export/route";
import { GET as reportRoute } from "@/app/api/v1/reports/route";
import { prisma } from "@/lib/db";
import { listNotifications } from "@/modules/notifications/service";
import { processTicketMetrics } from "@/modules/reports/metrics";
import { reportQuerySchema } from "@/modules/reports/schemas";
import { getReport } from "@/modules/reports/service";
import { createCommentSchema } from "@/modules/tickets/schemas";
import { addComment, createTicket, getTicket, updateTicket } from "@/modules/tickets/service";
import { processQuotaAlerts } from "@/modules/time/quota-alerts";
import { createTimeEntry } from "@/modules/time/service";
import { NextRequest } from "next/server";
import { createSession, SESSION_COOKIE } from "@/modules/auth/session";
import { callRoute } from "./api-helpers";
import { html, seedFixtures, type Fixtures } from "./helpers";
import { publicReply, ticketInput } from "./mail-helpers";

let f: Fixtures;

/** CSV-Download wie im Browser (mit Sitzung); `bytes` enthält die Datei unverändert (mit BOM). */
async function download(user: { id: string }, url: string) {
  const { token } = await createSession({ userId: user.id, authMethod: "DEV" });
  const res = await exportRoute(new NextRequest(url, { headers: { cookie: `${SESSION_COOKIE}=${token}` } }), { params: Promise.resolve({}) });
  const bytes = Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, bytes, text: bytes.toString("utf8") };
}
const at = (iso: string) => new Date(iso);
const NOW = at("2026-10-24T08:00:00Z");
const PERIOD = { period: "custom" as const, from: "2026-10-12", to: "2026-10-23" };
const query = (extra: object = {}) => reportQuerySchema.parse({ ...PERIOD, ...extra });

/**
 * Vier Tickets in zwei Wochen (Berlin = UTC+2, Geschäftszeit Mo–Fr 8–17 Uhr, Standard-SLA):
 *  T1 Alpha  Mo 12.10. 10:00, Antwort 12:30 (150 min), gelöst Di 10:00 (540 min)          – Kategorie, E-Mail
 *  T2 Alpha  Mi 14.10. 16:00, Antwort Do 9:00 (120 min), gelöst Do 15:00, Kunde schreibt, wieder gelöst Fr 10:00 (720 min)
 *  T3 Beta   Fr 16.10. 8:00, Antwort 8:30 (30 min), offen                                    – Telefon
 *  T4 Alpha  Mo 19.10. 9:00, HOCH, Antwort 12:00 (180 min > 120), gelöst Di 9:00 (540 min > 480)
 */
async function seedHistory() {
  const t1 = await createTicket(f.agentCtx, ticketInput(f, { channel: "EMAIL", categoryId: f.category.id }), at("2026-10-12T08:00:00Z"));
  await addComment(f.agentCtx, t1.id, publicReply("Antwort"), at("2026-10-12T10:30:00Z"));
  await updateTicket(f.agentCtx, t1.id, { status: "SOLVED" }, at("2026-10-13T08:00:00Z"));

  const t2 = await createTicket(f.agentCtx, ticketInput(f, { channel: "EMAIL", categoryId: f.category.id }), at("2026-10-14T14:00:00Z"));
  await addComment(f.agentCtx, t2.id, publicReply("Antwort"), at("2026-10-15T07:00:00Z"));
  await updateTicket(f.agentCtx, t2.id, { status: "SOLVED" }, at("2026-10-15T13:00:00Z"));
  await addComment(f.agentCtx, t2.id, createCommentSchema.parse({ kind: "CUSTOMER_MESSAGE", bodyHtml: html("Doch noch nicht.") }), at("2026-10-15T14:00:00Z"));
  await updateTicket(f.agentCtx, t2.id, { status: "SOLVED" }, at("2026-10-16T08:00:00Z"));

  const t3 = await createTicket(f.agentCtx, ticketInput(f, { organizationId: f.orgB.id, contactId: f.contactB.id, channel: "PHONE" }), at("2026-10-16T06:00:00Z"));
  await addComment(f.agentCtx, t3.id, publicReply("Antwort"), at("2026-10-16T06:30:00Z"));

  const t4 = await createTicket(f.adminCtx, ticketInput(f, { priority: "HIGH", channel: "EMAIL" }), at("2026-10-19T07:00:00Z"));
  await addComment(f.adminCtx, t4.id, publicReply("Antwort"), at("2026-10-19T10:00:00Z"));
  await updateTicket(f.adminCtx, t4.id, { status: "SOLVED" }, at("2026-10-20T07:00:00Z"));

  // Zeiten: 60 min Support (abrechenbar, Vertrag Alpha), 30 min Intern, 45 min Support bei Beta (ohne Vertrag).
  await createTimeEntry(f.agentCtx, { ticketId: t1.id, serviceTypeId: f.support.id, workDate: "2026-10-12", durationMinutes: 60, description: "Analyse" });
  await createTimeEntry(f.agentCtx, { ticketId: t2.id, serviceTypeId: f.internal.id, workDate: "2026-10-15", durationMinutes: 30, description: "Abstimmung" });
  await createTimeEntry(f.adminCtx, { ticketId: t3.id, serviceTypeId: f.support.id, workDate: "2026-10-16", durationMinutes: 45, description: "Telefonat" });
  // Außerhalb des Zeitraums
  await createTimeEntry(f.agentCtx, { ticketId: t1.id, serviceTypeId: f.support.id, workDate: "2026-10-05", durationMinutes: 90, description: "Vorher" });

  // Umfragen: T1 zufrieden, T2 unzufrieden, T4 gesendet und offen.
  const survey = (ticketId: string, sentAt: string, rating?: "SATISFIED" | "UNSATISFIED", respondedAt?: string) =>
    prisma.satisfactionSurvey.create({
      data: {
        ticketId,
        organizationId: f.orgA.id,
        contactId: f.contactA.id,
        channel: "EMAIL",
        sentAt: at(sentAt),
        expiresAt: new Date(at(sentAt).getTime() + 30 * 86_400_000),
        ...(rating ? { rating, firstRespondedAt: at(respondedAt!), respondedAt: at(respondedAt!), feedback: rating === "UNSATISFIED" ? "=HYPERLINK(\"x\")" : null } : {}),
      },
    });
  await survey(t1.id, "2026-10-13T08:05:00Z", "SATISFIED", "2026-10-14T09:00:00Z");
  await survey(t2.id, "2026-10-16T08:05:00Z", "UNSATISFIED", "2026-10-17T09:00:00Z");
  await survey(t4.id, "2026-10-20T07:05:00Z");

  expect(await processTicketMetrics()).toBe(4);
  expect(await processTicketMetrics()).toBe(0);
  return { t1, t2, t3, t4 };
}

beforeEach(async () => {
  f = await seedFixtures();
});

describe("Auswertung: Kennzahlen in SQL", () => {
  it("rechnet Eingang, Lösungen, Geschäftszeiten (Median, P90), SLA-Quote, Wiederöffnungen, CSAT und Aufwand", async () => {
    const { t2 } = await seedHistory();
    expect(await prisma.ticket.findUniqueOrThrow({ where: { id: t2.id } })).toMatchObject({ reopenCount: 1, firstResponseBusinessMinutes: 120, resolutionBusinessMinutes: 720 });
    expect((await getTicket(f.agentCtx, t2.id)).reopenCount).toBe(1);

    const r = await getReport(f.adminCtx, query(), NOW);
    expect(r.period).toMatchObject({ fromDay: "2026-10-12", toDay: "2026-10-23", days: 12, bucket: "day" });
    expect(r.kpis).toMatchObject({
      created: 4,
      solved: 3,
      openNow: 1,
      reopened: 1,
      reopenRate: 33.3,
      firstResponse: { median: 135, p90: 171, count: 4 },
      resolution: { median: 540, p90: 684, count: 3 },
      sla: { firstResponse: { met: 3, breached: 1, rate: 75 }, resolution: { met: 2, breached: 1, rate: 66.7 } },
      csat: { sent: 3, responded: 2, satisfied: 1, neutral: 0, unsatisfied: 1, satisfiedShare: 50, responseRate: 66.7 },
      effort: { totalMinutes: 135, billableMinutes: 105, nonBillableMinutes: 30 },
    });
    expect(r.previous).toMatchObject({ created: 0, solved: 0, firstResponseMedian: null });

    // Verlauf: Summen und offener Bestand am Ende
    expect(r.series).toHaveLength(12);
    expect(r.series.reduce((a, s) => a + s.created, 0)).toBe(4);
    expect(r.series.reduce((a, s) => a + s.solved, 0)).toBe(3);
    expect(r.series[0]).toMatchObject({ key: "2026-10-12", created: 1, solved: 0, backlog: 1 });
    expect(r.series[1]).toMatchObject({ key: "2026-10-13", solved: 1, backlog: 0 });
    expect(r.series.at(-1)).toMatchObject({ key: "2026-10-23", backlog: 1 });

    // Eingang nach Wochentag × Stunde (Berliner Zeit)
    expect(r.heatmap[0]![10]).toBe(1);
    expect(r.heatmap[0]![9]).toBe(1);
    expect(r.heatmap[2]![16]).toBe(1);
    expect(r.heatmap[4]![8]).toBe(1);
    expect(r.heatmap.flat().reduce((a, b) => a + b, 0)).toBe(4);

    expect(r.categories).toEqual([
      { categoryId: f.category.id, name: "SAP Business One", color: "blue", created: 2, solved: 2, resolutionMedian: 630 },
      { categoryId: null, name: "Ohne Kategorie", color: null, created: 2, solved: 1, resolutionMedian: 540 },
    ]);
    expect(r.channels.find((c) => c.channel === "EMAIL")).toMatchObject({ created: 3, solved: 3 });
    expect(r.channels.find((c) => c.channel === "PHONE")).toMatchObject({ created: 1, solved: 0, firstResponseMedian: 30 });
    expect(r.customers.map((c) => [c.name, c.created, c.solved, c.openNow, c.effortMinutes])).toEqual([
      ["Alpha Maschinenbau GmbH", 3, 3, 0, 90],
      ["Beta Logistik AG", 1, 0, 1, 45],
    ]);
    expect(r.effortByServiceType.map((s) => [s.name, s.totalMinutes, s.billableMinutes, s.nonBillableMinutes])).toEqual([
      ["Support", 105, 105, 0],
      ["Intern", 30, 0, 30],
    ]);
    expect(r.assignees.find((a) => a.userId === f.agent.id)).toMatchObject({ solved: 2, csatResponses: 2, satisfiedShare: 50, effortMinutes: 90 });
    expect(r.surveys.map((s) => s.rating)).toEqual(["UNSATISFIED", "SATISFIED"]);
    expect(r.ai).toBeNull();
    expect(r.quotas).toEqual([expect.objectContaining({ contractName: "Wartungsvertrag Alpha", includedMinutes: 600 })]);

    // Filter: Kanal, Kategorie „ohne“, Bearbeiter (beim Aufwand: Mitarbeiter der Buchung)
    expect((await getReport(f.adminCtx, query({ channel: "PHONE" }), NOW)).kpis.created).toBe(1);
    expect((await getReport(f.adminCtx, query({ categoryId: "none" }), NOW)).kpis.created).toBe(2);
    const byAdmin = await getReport(f.adminCtx, query({ assignee: f.admin.id }), NOW);
    expect(byAdmin.kpis).toMatchObject({ created: 1, solved: 1, effort: { totalMinutes: 45 } });
  });

  it("bleibt im Kundenumfang – auch mit Filter auf fremde Kunden", async () => {
    await seedHistory();
    const restricted = await getReport(f.restrictedCtx, query(), NOW);
    expect(restricted.kpis).toMatchObject({ created: 3, openNow: 0, effort: { totalMinutes: 90 } });
    expect(restricted.customers.map((c) => c.name)).toEqual(["Alpha Maschinenbau GmbH"]);
    expect(restricted.channels.find((c) => c.channel === "PHONE")).toBeUndefined();
    const foreign = await getReport(f.restrictedCtx, query({ organizationId: f.orgB.id }), NOW);
    expect(foreign.kpis).toMatchObject({ created: 0, openNow: 0, effort: { totalMinutes: 0 } });
    expect(foreign.quotas).toEqual([]);

    // Über die API: Agenten dürfen, Filterlisten auch kommagetrennt.
    const res = await callRoute(reportRoute, f.restricted, { url: `http://localhost:3000/api/v1/reports?period=custom&from=2026-10-12&to=2026-10-23&organizationId=${f.orgA.id},${f.orgB.id}` });
    expect(res.status).toBe(200);
    expect(res.json.customers.map((c: { name: string }) => c.name)).toEqual(["Alpha Maschinenbau GmbH"]);
    expect((await callRoute(reportRoute, f.agent, { url: "http://localhost:3000/api/v1/reports?period=custom&from=2026-10-12" })).status).toBe(400);
  });

  it("exportiert jede Tabelle als CSV – protokolliert und gegen Formeln abgesichert", async () => {
    await seedHistory();
    await prisma.organization.update({ where: { id: f.orgB.id }, data: { name: "=Beta Logistik" } });
    const url = (table: string) => `http://localhost:3000/api/v1/reports/export?table=${table}&period=custom&from=2026-10-12&to=2026-10-23`;
    const customers = await download(f.admin, url("customers"));
    expect(customers.status).toBe(200);
    expect(customers.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(customers.headers.get("content-disposition")).toBe('attachment; filename="auswertung-kunden-2026-10-12-bis-2026-10-23.csv"');
    // UTF-8 mit BOM (Excel)
    expect([...customers.bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(customers.text).toContain("Kunde;Neue Tickets;Gelöste Tickets;");
    expect(customers.text).toContain("Alpha Maschinenbau GmbH;3;3;0;1,50;1,00;0,50");
    expect(customers.text).toContain("'=Beta Logistik;1;0;1;0,75;0,75;0,00");
    const surveys = await download(f.admin, url("surveys"));
    expect(surveys.text).toContain("Unzufrieden;\"'=HYPERLINK(\"\"x\"\")\"");
    for (const table of ["series", "effort", "categories", "channels", "assignees", "quotas"]) {
      expect((await download(f.admin, url(table))).status).toBe(200);
    }
    expect((await download(f.admin, url("geheim"))).status).toBe(400);

    const logs = await prisma.auditLog.findMany({ where: { action: "report.export" }, orderBy: { at: "asc" } });
    expect(logs).toHaveLength(8);
    expect(logs[0]).toMatchObject({ actorUserId: f.admin.id, entityType: "report", entityId: "customers" });
    expect(logs[0]!.metadata).toMatchObject({ table: "customers", period: "custom", from: "2026-10-12", to: "2026-10-23", rows: 2 });

    // Eingeschränkter Agent: nur der eigene Kunde in der Datei.
    const restricted = await download(f.restricted, url("customers"));
    expect(restricted.text).toContain("Alpha Maschinenbau GmbH");
    expect(restricted.text).not.toContain("Beta");
  });
});

describe("Kontingent-Warnung", () => {
  const entry = (ticketId: string, workDate: string, minutes: number) =>
    prisma.timeEntry.create({
      data: { ticketId, organizationId: f.orgA.id, userId: f.agent.id, serviceTypeId: f.support.id, contractId: f.contractA.id, workDate: new Date(`${workDate}T00:00:00Z`), durationMinutes: minutes, billableMinutes: minutes, billable: true, description: "Arbeit", hourlyRateCents: 13000, amountCents: minutes * 216 },
    });

  it("meldet 80 % und 100 % je Periode genau einmal – an Administratoren und Bearbeiter offener Tickets", async () => {
    const ticket = await createTicket(f.agentCtx, ticketInput(f, { assigneeId: f.agent.id }));
    await entry(ticket.id, "2026-10-05", 300);
    expect(await processQuotaAlerts(at("2026-10-20T10:00:00Z"))).toEqual({ alerts: 0, notified: 0 });

    await entry(ticket.id, "2026-10-06", 200); // 500 von 600 = 83 %
    // Nicht abrechenbare Buchungen zählen nicht.
    await prisma.timeEntry.create({ data: { ticketId: ticket.id, organizationId: f.orgA.id, userId: f.agent.id, serviceTypeId: f.internal.id, contractId: f.contractA.id, workDate: new Date("2026-10-06T00:00:00Z"), durationMinutes: 300, billableMinutes: 0, billable: false, description: "Intern", hourlyRateCents: 0, amountCents: 0 } });
    expect(await processQuotaAlerts(at("2026-10-20T10:00:00Z"))).toEqual({ alerts: 1, notified: 2 });
    expect(await processQuotaAlerts(at("2026-10-20T10:15:00Z"))).toEqual({ alerts: 0, notified: 0 });
    const notes = await prisma.notification.findMany({ where: { type: "QUOTA_WARNING" } });
    expect(notes.map((n) => n.userId).sort()).toEqual([f.admin.id, f.agent.id].sort());
    expect(notes[0]).toMatchObject({ organizationId: f.orgA.id, ticketId: null, title: "Kontingent zu 80 % verbraucht: Alpha Maschinenbau GmbH" });
    expect(notes[0]!.body).toBe("Wartungsvertrag Alpha: 8,3 h von 10 h in diesem Monat (83 %).");

    // Sichtbar mit Ziel Kunde – auch für Agenten mit Zugriff auf genau diesen Kunden, nie für andere Kunden.
    const list = await listNotifications(f.agentCtx);
    expect(list.items[0]).toMatchObject({ type: "QUOTA_WARNING", organizationId: f.orgA.id, ticketNumber: null });
    expect((await listNotifications({ ...f.agentCtx, scope: { kind: "restricted", organizationIds: [f.orgB.id] } })).items.some((n) => n.type === "QUOTA_WARNING")).toBe(false);

    await entry(ticket.id, "2026-10-07", 100); // 600 = 100 %
    expect(await processQuotaAlerts(at("2026-10-21T10:00:00Z"))).toEqual({ alerts: 1, notified: 2 });
    expect((await prisma.notification.findFirstOrThrow({ where: { type: "QUOTA_WARNING", userId: f.admin.id }, orderBy: { createdAt: "desc" } })).title).toBe("Kontingent aufgebraucht: Alpha Maschinenbau GmbH");

    // Neue Periode (November): wieder von vorn; 80 % und 100 % im selben Lauf → eine Meldung „aufgebraucht“.
    await entry(ticket.id, "2026-11-02", 650);
    expect(await processQuotaAlerts(at("2026-11-02T12:00:00Z"))).toEqual({ alerts: 2, notified: 2 });
    expect(await prisma.quotaAlert.count()).toBe(4);
    expect(await prisma.auditLog.count({ where: { action: "contract.quota_alert" } })).toBe(3);
  });
});
