import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";
import { GET as configRoute } from "@/app/api/agent/v1/config/route";
import { POST as enrollRoute } from "@/app/api/agent/v1/enroll/route";
import { POST as resultsRoute } from "@/app/api/agent/v1/results/route";
import { GET as adminRoute } from "@/app/api/v1/admin/monitoring/route";
import { POST as createCheckRoute } from "@/app/api/v1/admin/monitoring/checks/route";
import { GET as checkRoute } from "@/app/api/v1/monitoring/checks/[id]/route";
import { GET as overviewRoute } from "@/app/api/v1/monitoring/route";
import { GET as ticketRoute } from "@/app/api/v1/tickets/[id]/route";
import { prisma } from "@/lib/db";
import { createSession, SESSION_COOKIE } from "@/modules/auth/session";
import { AGENT_RATE_LIMIT_PER_MINUTE, consumeAgentRate, resetEnrollFailures } from "@/modules/monitoring/agent-api";
import { createAgent, createCheck, createMaintenance, deleteAgent, updateAgent, updateCheck } from "@/modules/monitoring/admin";
import { cleanupMonitoring, evaluateMonitoring, runEvaluation } from "@/modules/monitoring/evaluate";
import { createCheckSchema, createMaintenanceSchema, updateCheckSchema } from "@/modules/monitoring/schemas";
import { monitoringOverview } from "@/modules/monitoring/service";
import { systemUpdateTicket } from "@/modules/tickets/service";
import { workerCtx } from "@/lib/context";
import { JOBS } from "@/worker/jobs";
import { seedFixtures, type Fixtures } from "./helpers";

let f: Fixtures;

beforeEach(async () => {
  f = await seedFixtures();
  resetEnrollFailures();
});

type Route<P extends Record<string, string>> = (req: NextRequest, ctx: { params: Promise<P> }) => Promise<Response>;

async function call<P extends Record<string, string>>(route: Route<P>, options: { method?: string; body?: unknown; rawBody?: string; token?: string; authorization?: string; params?: P; url?: string } = {}) {
  const headers: Record<string, string> = {};
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.authorization) headers.authorization = options.authorization;
  if (options.body !== undefined || options.rawBody !== undefined) headers["content-type"] = "application/json";
  const req = new NextRequest(options.url ?? "http://localhost:3000/api/agent/v1/x", {
    method: options.method ?? (options.body !== undefined || options.rawBody !== undefined ? "POST" : "GET"),
    headers,
    body: options.rawBody ?? (options.body !== undefined ? JSON.stringify(options.body) : undefined),
  });
  const res = await route(req, { params: Promise.resolve(options.params ?? ({} as P)) });
  const text = await res.text();
  return { status: res.status, headers: res.headers, json: text ? (JSON.parse(text) as Record<string, any>) : null }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

async function asUser<P extends Record<string, string>>(route: Route<P>, user: { id: string }, options: { params?: P; url?: string; method?: string; body?: unknown } = {}) {
  const { token } = await createSession({ userId: user.id, authMethod: "DEV" });
  const req = new NextRequest(options.url ?? "http://localhost:3000/api/v1/monitoring", {
    method: options.method ?? "GET",
    headers: { cookie: `${SESSION_COOKIE}=${token}`, ...(options.body !== undefined ? { "content-type": "application/json", origin: "http://localhost:3000" } : {}) },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const res = await route(req, { params: Promise.resolve(options.params ?? ({} as P)) });
  const text = await res.text();
  return { status: res.status, json: text ? (JSON.parse(text) as Record<string, any>) : null }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** Agent anlegen und einrichten; liefert Agent-ID und Schlüssel. */
async function enrolledAgent(organizationId = f.orgA.id, name = "SAP-Server") {
  const created = await createAgent(f.adminCtx, { organizationId, name });
  const res = await call(enrollRoute, { body: { code: created.enrollment.code, hostname: "sap01.intern", version: "1.0.0", os: "windows/amd64" } });
  expect(res.status).toBe(200);
  return { id: created.agent.id, token: res.json!.token as string, code: created.enrollment.code };
}

async function tcpCheck(agentId: string, name = "SQL Server", extra: Record<string, unknown> = {}) {
  return createCheck(f.adminCtx, createCheckSchema.parse({ agentId, name, type: "TCP", params: { host: "sql01", port: 1433 }, ...extra }));
}

const result = (checkId: string, status: "OK" | "FAIL" | "UNKNOWN", at = new Date(), message: string | null = null) => ({ checkId, at: at.toISOString(), status, latencyMs: 12, message });

async function post(token: string, results: unknown[]) {
  return call(resultsRoute, { token, body: { results } });
}

async function failTimes(token: string, checkId: string, n: number, message = "Verbindung abgelehnt") {
  for (let i = 0; i < n; i++) expect((await post(token, [result(checkId, "FAIL", new Date(Date.now() - (n - i) * 1000), message)])).status).toBe(200);
}

describe("Agent-Schnittstelle: Einrichtung", () => {
  it("tauscht den Einrichtungscode einmalig gegen einen Schlüssel; gespeichert werden nur Hashes", async () => {
    const created = await createAgent(f.adminCtx, { organizationId: f.orgA.id, name: "SAP-Server" });
    expect(created.enrollment.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(created.enrollment.commands.windows).toContain(`--code ${created.enrollment.code}`);

    // Kleinbuchstaben und fehlende Bindestriche werden toleriert.
    const res = await call(enrollRoute, { body: { code: created.enrollment.code.toLowerCase().replace(/-/g, ""), hostname: "sap01", version: "1.0.0" } });
    expect(res.status).toBe(200);
    expect(res.json!.token).toMatch(/^sda1\./);
    const row = await prisma.monitorAgent.findUniqueOrThrow({ where: { id: created.agent.id } });
    expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(res.json!.token);
    expect(row.enrollCodeHash).toBeNull();
    expect(row.hostname).toBe("sap01");

    // Zweite Verwendung desselben Codes: abgelehnt.
    const again = await call(enrollRoute, { body: { code: created.enrollment.code } });
    expect(again.status).toBe(401);
    // Der Schlüssel funktioniert.
    expect((await call(configRoute, { token: res.json!.token })).status).toBe(200);
    expect(await prisma.auditLog.count({ where: { action: "monitoring.agent_enroll", entityId: created.agent.id } })).toBe(1);
  });

  it("lehnt abgelaufene, falsche und gesperrte Codes ab und bremst Rateversuche", async () => {
    const created = await createAgent(f.adminCtx, { organizationId: f.orgA.id, name: "Abgelaufen" });
    await prisma.monitorAgent.update({ where: { id: created.agent.id }, data: { enrollCodeExpiresAt: new Date(Date.now() - 1000) } });
    expect((await call(enrollRoute, { body: { code: created.enrollment.code } })).status).toBe(401);
    expect((await call(enrollRoute, { body: { code: "AAAA-BBBB-CCCC" } })).status).toBe(401);
    expect((await call(enrollRoute, { body: { code: "kein code!" } })).status).toBe(401);

    const blocked = await createAgent(f.adminCtx, { organizationId: f.orgA.id, name: "Gesperrt" });
    await updateAgent(f.adminCtx, blocked.agent.id, { isActive: false });
    expect((await call(enrollRoute, { body: { code: blocked.enrollment.code } })).status).toBe(401);

    for (let i = 0; i < 10; i++) await call(enrollRoute, { body: { code: "AAAA-BBBB-CCCC" } });
    expect((await call(enrollRoute, { body: { code: "AAAA-BBBB-CCCC" } })).status).toBe(429);
  });
});

describe("Agent-Schnittstelle: Anmeldung und Eingaben", () => {
  it("lehnt fehlende, falsche, gesperrte und entfernte Schlüssel mit 401 ab", async () => {
    const agent = await enrolledAgent();
    expect((await call(configRoute, {})).status).toBe(401);
    expect((await call(configRoute, { authorization: "Basic abc" })).status).toBe(401);
    expect((await call(configRoute, { token: "sda1.kaputt" })).status).toBe(401);
    const forged = agent.token.slice(0, -4) + (agent.token.endsWith("AAAA") ? "BBBB" : "AAAA");
    const wrong = await call(configRoute, { token: forged });
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get("www-authenticate")).toContain("Bearer");

    await updateAgent(f.adminCtx, agent.id, { isActive: false });
    expect((await call(configRoute, { token: agent.token })).status).toBe(401);
    await updateAgent(f.adminCtx, agent.id, { isActive: true });
    expect((await call(configRoute, { token: agent.token })).status).toBe(200);
    await deleteAgent(f.adminCtx, agent.id);
    expect((await call(resultsRoute, { token: agent.token, body: { results: [] } })).status).toBe(401);
  });

  it("liefert nur die eigenen, eingeschalteten Prüfungen", async () => {
    const a = await enrolledAgent();
    const b = await enrolledAgent(f.orgB.id, "Beta-Server");
    const own = await tcpCheck(a.id);
    await tcpCheck(a.id, "Ausgeschaltet", { enabled: false });
    await tcpCheck(b.id, "Fremd");
    const res = await call(configRoute, { token: a.token });
    expect(res.json!.checks.map((c: { id: string }) => c.id)).toEqual([own.id]);
    expect(res.json!.checks[0]).toMatchObject({ type: "TCP", intervalSeconds: 60, params: { host: "sql01", port: 1433, timeoutMs: 5000 } });
    expect(res.json!.heartbeatSeconds).toBe(60);
  });

  it("verwirft Ergebnisse für Prüfungen anderer Agenten und Kunden", async () => {
    const a = await enrolledAgent();
    const b = await enrolledAgent(f.orgB.id, "Beta-Server");
    const foreign = await tcpCheck(b.id, "Beta SQL");
    const own = await tcpCheck(a.id);
    const res = await post(a.token, [result(foreign.id, "FAIL"), result(own.id, "OK"), result("gibt-es-nicht", "OK")]);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ accepted: 1, rejected: [{ index: 0, checkId: foreign.id, reason: "unknown_check" }, { index: 2, reason: "unknown_check" }] });
    expect(await prisma.monitorResult.count({ where: { checkId: foreign.id } })).toBe(0);
    expect((await prisma.monitorCheck.findUniqueOrThrow({ where: { id: foreign.id } })).state).toBe("UNKNOWN");
    expect((await prisma.monitorCheck.findUniqueOrThrow({ where: { id: own.id } })).state).toBe("UP");
  });

  it("prüft Eingaben: Zeitfenster, Größe, JSON, Schema", async () => {
    const a = await enrolledAgent();
    const check = await tcpCheck(a.id);
    const old = await post(a.token, [result(check.id, "OK", new Date(Date.now() - 8 * 86_400_000))]);
    expect(old.json).toMatchObject({ accepted: 0, rejected: [{ reason: "time_out_of_range" }] });
    expect((await call(resultsRoute, { token: a.token, rawBody: "{kaputt" })).status).toBe(400);
    expect((await call(resultsRoute, { token: a.token, body: { results: [{ checkId: check.id, at: "gestern", status: "OK" }] } })).status).toBe(400);
    expect((await call(resultsRoute, { token: a.token, body: { results: [{ checkId: check.id, at: new Date().toISOString(), status: "VIELLEICHT" }] } })).status).toBe(400);
    const tooMany = Array.from({ length: 501 }, () => result(check.id, "OK"));
    expect((await post(a.token, tooMany)).status).toBe(400);
    const huge = await call(resultsRoute, { token: a.token, rawBody: JSON.stringify({ results: [], pad: "x".repeat(600 * 1024) }) });
    expect(huge.status).toBe(413);
    // Steuerzeichen in Meldungen werden entfernt, lange Texte gekürzt.
    await post(a.token, [result(check.id, "FAIL", new Date(), `Fehler\u0000\u001b[31m rot ${"x".repeat(2000)}`)]);
    const stored = await prisma.monitorResult.findFirstOrThrow({ where: { checkId: check.id, status: "FAIL" } });
    expect(stored.message).not.toMatch(/[\u0000-\u001f]/);
    expect(stored.message!.length).toBeLessThanOrEqual(500);
  });

  it("begrenzt die Anfragen je Agent und Minute", async () => {
    const a = await enrolledAgent();
    const now = new Date();
    for (let i = 0; i < AGENT_RATE_LIMIT_PER_MINUTE; i++) await consumeAgentRate(a.id, now);
    await expect(consumeAgentRate(a.id, now)).rejects.toMatchObject({ status: 429 });
    // Neues Minutenfenster: wieder frei.
    await expect(consumeAgentRate(a.id, new Date(now.getTime() + 61_000))).resolves.toBeUndefined();
  });
});

describe("Auswertung: Ausfall, Ticket, Benachrichtigung, Wiederherstellung", () => {
  it("erzeugt nach N Fehlschlägen genau ein internes Ticket und je Benutzer mit Kundenzugriff eine Benachrichtigung – ohne E-Mail", async () => {
    const a = await enrolledAgent();
    const check = await tcpCheck(a.id);
    await failTimes(a.token, check.id, 2);
    expect((await prisma.monitorCheck.findUniqueOrThrow({ where: { id: check.id } })).state).toBe("UNKNOWN");
    await runEvaluation();
    expect(await prisma.ticket.count()).toBe(0);

    await failTimes(a.token, check.id, 1);
    expect((await prisma.monitorCheck.findUniqueOrThrow({ where: { id: check.id } })).state).toBe("DOWN");
    await evaluateMonitoring();
    await evaluateMonitoring();
    await post(a.token, [result(check.id, "FAIL")]);
    await runEvaluation();

    const tickets = await prisma.ticket.findMany({ include: { comments: true } });
    expect(tickets).toHaveLength(1);
    const ticket = tickets[0]!;
    expect(ticket).toMatchObject({ channel: "MONITORING", priority: "HIGH", organizationId: f.orgA.id, contactId: null, lastCustomerMessageAt: null });
    expect(ticket.subject).toBe(`Monitoring: „SQL Server“ bei ${f.orgA.name} gestört`);
    expect(ticket.comments).toHaveLength(1);
    expect(ticket.comments[0]).toMatchObject({ visibility: "INTERNAL", authorType: "SYSTEM" });
    expect(ticket.comments[0]!.bodyText).toContain("Verbindung abgelehnt");

    // Keine E-Mail: weder vorgemerkt noch als Ereignis.
    expect(await prisma.mailMessage.count()).toBe(0);
    expect(await prisma.outboxEvent.count({ where: { type: { in: ["mail.queued", "comment.created"] } } })).toBe(0);

    const notifications = await prisma.notification.findMany({ where: { type: "MONITOR_DOWN" } });
    expect(notifications.map((n) => n.userId).sort()).toEqual([f.admin.id, f.agent.id, f.restricted.id].sort());
    expect(notifications.every((n) => n.ticketId === ticket.id)).toBe(true);
    expect(await prisma.monitorIncident.count()).toBe(1);

    // Ticketansicht: Hinweis „aus Monitoring“.
    const view = await asUser(ticketRoute, f.agent, { params: { id: String(ticket.number) }, url: `http://localhost:3000/api/v1/tickets/${ticket.number}` });
    expect(view.json!.monitoring).toMatchObject({ kind: "CHECK", checkId: check.id, title: "SQL Server" });
  });

  it("schreibt bei Wiederherstellung einen internen Vermerk mit Ausfalldauer; das Ticket bleibt offen", async () => {
    const a = await enrolledAgent();
    const check = await tcpCheck(a.id, "SAP B1 Service Layer", { failureThreshold: 1 });
    await post(a.token, [result(check.id, "FAIL", new Date(Date.now() - 14 * 60_000)), result(check.id, "FAIL", new Date(Date.now() - 1000))]);
    await runEvaluation();
    const ticket = await prisma.ticket.findFirstOrThrow();
    await post(a.token, [result(check.id, "OK")]);
    await runEvaluation();
    await runEvaluation();

    const notes = await prisma.comment.findMany({ where: { ticketId: ticket.id }, orderBy: { createdAt: "asc" } });
    expect(notes).toHaveLength(2);
    expect(notes[1]).toMatchObject({ visibility: "INTERNAL", authorType: "SYSTEM" });
    expect(notes[1]!.bodyText).toMatch(/„SAP B1 Service Layer“ ist wieder erreichbar – nach 14 Min\./);
    expect((await prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } })).status).toBe("NEW");
    expect(await prisma.notification.count({ where: { type: "MONITOR_UP", ticketId: ticket.id } })).toBe(3);
    const incident = await prisma.monitorIncident.findFirstOrThrow();
    expect(incident.endedAt).not.toBeNull();
    expect(await prisma.mailMessage.count()).toBe(0);
  });

  it("legt nach einem geschlossenen Ticket beim nächsten Ausfall ein neues an", async () => {
    const a = await enrolledAgent();
    const check = await tcpCheck(a.id, "SQL", { failureThreshold: 1 });
    await post(a.token, [result(check.id, "FAIL", new Date(Date.now() - 60_000))]);
    await runEvaluation();
    const first = await prisma.ticket.findFirstOrThrow();
    // Während des Ausfalls geschlossen: kein zweites Ticket, solange der Ausfall andauert.
    await systemUpdateTicket(workerCtx(), first.id, { status: "CLOSED" });
    await post(a.token, [result(check.id, "FAIL", new Date(Date.now() - 50_000))]);
    await runEvaluation();
    expect(await prisma.ticket.count()).toBe(1);
    // Wiederherstellung: Vermerk auch im geschlossenen Ticket (interne Notizen bleiben möglich).
    await post(a.token, [result(check.id, "OK", new Date(Date.now() - 40_000))]);
    await runEvaluation();
    expect(await prisma.comment.count({ where: { ticketId: first.id, bodyText: { contains: "wieder erreichbar" } } })).toBe(1);
    // Neuer Ausfall → neues Ticket.
    await post(a.token, [result(check.id, "FAIL")]);
    await runEvaluation();
    const tickets = await prisma.ticket.findMany({ orderBy: { number: "asc" } });
    expect(tickets).toHaveLength(2);
    expect(tickets[1]!.status).toBe("NEW");
    expect(await prisma.monitorIncident.count()).toBe(2);
  });

  it("erkennt einen Agenten ohne Lebenszeichen als offline – ein Ticket je Agent, Vermerk bei Rückkehr", async () => {
    const a = await enrolledAgent();
    const c1 = await tcpCheck(a.id, "SQL");
    const c2 = await tcpCheck(a.id, "HANA");
    await post(a.token, [result(c1.id, "OK"), result(c2.id, "OK")]);
    await prisma.monitorAgent.update({ where: { id: a.id }, data: { lastSeenAt: new Date(Date.now() - 5 * 60_000) } });

    await runEvaluation();
    await runEvaluation();
    const agent = await prisma.monitorAgent.findUniqueOrThrow({ where: { id: a.id } });
    expect(agent.offlineSince).not.toBeNull();
    expect((await prisma.monitorCheck.findMany({ where: { agentId: a.id } })).map((c) => c.state)).toEqual(["UNKNOWN", "UNKNOWN"]);
    const tickets = await prisma.ticket.findMany();
    expect(tickets).toHaveLength(1);
    expect(tickets[0]!.subject).toBe(`Monitoring: Agent „SAP-Server“ bei ${f.orgA.name} offline`);
    expect(await prisma.monitorIncident.count({ where: { kind: "AGENT_OFFLINE", endedAt: null } })).toBe(1);
    expect(await prisma.notification.count({ where: { type: "MONITOR_DOWN" } })).toBe(3);

    // Übersicht: rot.
    const overview = await monitoringOverview(f.agentCtx);
    expect(overview.organizations[0]).toMatchObject({ health: "down", agentsOffline: 1 });

    // Rückkehr: Lebenszeichen ohne Ergebnisse genügt.
    expect((await post(a.token, [])).status).toBe(200);
    await runEvaluation();
    expect(await prisma.monitorIncident.count({ where: { endedAt: null } })).toBe(0);
    expect(await prisma.comment.count({ where: { ticketId: tickets[0]!.id, bodyText: { contains: "„Agent SAP-Server“ ist wieder erreichbar" } } })).toBe(1);
  });

  it("unterdrückt im Wartungsfenster Ticket und Benachrichtigung; dauert der Ausfall an, folgen beide danach", async () => {
    const a = await enrolledAgent();
    const check = await tcpCheck(a.id, "SQL", { failureThreshold: 1 });
    const now = Date.now();
    const window = await createMaintenance(f.adminCtx, createMaintenanceSchema.parse({ organizationId: f.orgA.id, startsAt: new Date(now - 60_000).toISOString(), endsAt: new Date(now + 30 * 60_000).toISOString(), reason: "Windows-Updates" }));
    await post(a.token, [result(check.id, "FAIL")]);
    await runEvaluation();
    expect((await prisma.monitorCheck.findUniqueOrThrow({ where: { id: check.id } })).state).toBe("DOWN");
    expect(await prisma.monitorIncident.count({ where: { notifiedAt: null } })).toBe(1);
    expect(await prisma.ticket.count()).toBe(0);
    expect(await prisma.notification.count()).toBe(0);

    // Fenster vorbei, Prüfung weiter gestört → jetzt Ticket.
    await prisma.monitorMaintenance.update({ where: { id: window.id }, data: { endsAt: new Date(Date.now() - 1000) } });
    await post(a.token, [result(check.id, "FAIL")]);
    await runEvaluation();
    expect(await prisma.ticket.count()).toBe(1);
    expect(await prisma.notification.count({ where: { type: "MONITOR_DOWN" } })).toBe(3);

    // Wartungsfenster nur für eine andere Prüfung: gilt hier nicht.
    const other = await tcpCheck(a.id, "Andere", { failureThreshold: 1 });
    const third = await tcpCheck(a.id, "Dritte", { failureThreshold: 1 });
    await createMaintenance(f.adminCtx, createMaintenanceSchema.parse({ organizationId: f.orgA.id, checkId: other.id, startsAt: new Date(now - 60_000).toISOString(), endsAt: new Date(now + 3_600_000).toISOString() }));
    await post(a.token, [result(other.id, "FAIL"), result(third.id, "FAIL")]);
    await runEvaluation();
    expect(await prisma.ticket.count()).toBe(2);
    expect(await prisma.monitorIncident.count({ where: { checkId: other.id, notifiedAt: null } })).toBe(1);
  });

  it("ruht bei ausgeschalteten Prüfungen und schließt einen offenen Ausfall", async () => {
    const a = await enrolledAgent();
    const check = await tcpCheck(a.id, "SQL", { failureThreshold: 1 });
    await post(a.token, [result(check.id, "FAIL")]);
    await runEvaluation();
    await updateCheck(f.adminCtx, check.id, updateCheckSchema.parse({ enabled: false }));
    expect((await prisma.monitorCheck.findUniqueOrThrow({ where: { id: check.id } })).state).toBe("PAUSED");
    await post(a.token, [result(check.id, "FAIL")]);
    await runEvaluation();
    expect((await prisma.monitorCheck.findUniqueOrThrow({ where: { id: check.id } })).state).toBe("PAUSED");
    expect(await prisma.monitorIncident.count({ where: { endedAt: null } })).toBe(0);
    expect(await prisma.notification.count({ where: { type: "MONITOR_UP" } })).toBe(0);
  });
});

describe("Kundentrennung und Berechtigungen", () => {
  it("zeigt Benutzern nur Kunden in ihrem Umfang; Verwaltung nur für Administratoren", async () => {
    const a = await enrolledAgent();
    const b = await enrolledAgent(f.orgB.id, "Beta-Server");
    await tcpCheck(a.id, "Alpha SQL");
    const betaCheck = await tcpCheck(b.id, "Beta SQL");

    const restricted = await asUser(overviewRoute, f.restricted);
    expect(restricted.status).toBe(200);
    expect(restricted.json!.organizations.map((o: { name: string }) => o.name)).toEqual([f.orgA.name]);
    const all = await asUser(overviewRoute, f.agent);
    expect(all.json!.organizations).toHaveLength(2);
    expect((await asUser(overviewRoute, f.restricted, { url: `http://localhost:3000/api/v1/monitoring?organizationId=${f.orgB.id}` })).status).toBe(404);
    expect((await asUser(checkRoute, f.restricted, { params: { id: betaCheck.id } })).status).toBe(404);
    expect((await asUser(checkRoute, f.agent, { params: { id: betaCheck.id } })).status).toBe(200);

    expect((await asUser(adminRoute, f.agent)).status).toBe(403);
    expect((await asUser(adminRoute, f.admin)).status).toBe(200);
    const admin = await asUser(adminRoute, f.admin);
    expect(JSON.stringify(admin.json)).not.toMatch(/tokenHash|enrollCodeHash/);
  });

  it("prüft die Parameter je Prüfart; es gibt keine Prüfart für Befehle", async () => {
    const a = await enrolledAgent();
    const bad = await asUser(createCheckRoute, f.admin, { method: "POST", url: "http://localhost:3000/api/v1/admin/monitoring/checks", body: { agentId: a.id, name: "Kaputt", type: "TCP", params: { host: "sql 01", port: 99999 } } });
    expect(bad.status).toBe(400);
    expect(bad.json!.error.details.map((d: { path: string }) => d.path).sort()).toEqual(["params.host", "params.port"]);
    const cmd = await asUser(createCheckRoute, f.admin, { method: "POST", url: "http://localhost:3000/api/v1/admin/monitoring/checks", body: { agentId: a.id, name: "Befehl", type: "COMMAND", params: { command: "rm -rf /" } } });
    expect(cmd.status).toBe(400);
    const extra = await asUser(createCheckRoute, f.admin, { method: "POST", url: "http://localhost:3000/api/v1/admin/monitoring/checks", body: { agentId: a.id, name: "Ping", type: "PING", params: { host: "sql01", command: "x" } } });
    expect(extra.status).toBe(400);
    const ok = await asUser(createCheckRoute, f.agent, { method: "POST", url: "http://localhost:3000/api/v1/admin/monitoring/checks", body: { agentId: a.id, name: "Ping", type: "PING", params: { host: "sql01" } } });
    expect(ok.status).toBe(403);
  });
});

describe("Aufbewahrung und Tagesverfügbarkeit", () => {
  it("löscht Einzelergebnisse nach 30 Tagen und behält die Tagesverfügbarkeit", async () => {
    const a = await enrolledAgent();
    const check = await tcpCheck(a.id);
    const now = new Date();
    // Ältere Ergebnisse direkt anlegen (die Schnittstelle nimmt höchstens 7 Tage alte an).
    const old = new Date(now.getTime() - 35 * 86_400_000);
    await prisma.monitorResult.createMany({ data: [{ checkId: check.id, organizationId: f.orgA.id, at: old, status: "OK" }] });
    await prisma.monitorDaily.create({ data: { checkId: check.id, organizationId: f.orgA.id, day: new Date(`${old.toISOString().slice(0, 10)}T00:00:00Z`), okCount: 1 } });
    await post(a.token, [result(check.id, "OK", new Date(now.getTime() - 3000)), result(check.id, "OK", new Date(now.getTime() - 2000)), result(check.id, "FAIL", new Date(now.getTime() - 1000))]);

    const today = await prisma.monitorDaily.findUniqueOrThrow({ where: { checkId_day: { checkId: check.id, day: new Date(`${now.toISOString().slice(0, 10)}T00:00:00Z`) } } });
    expect(today).toMatchObject({ okCount: 2, failCount: 1, unknownCount: 0 });

    expect(await cleanupMonitoring(now)).toMatchObject({ results: 1 });
    expect(await prisma.monitorResult.count({ where: { checkId: check.id } })).toBe(3);
    expect(await prisma.monitorDaily.count({ where: { checkId: check.id } })).toBe(2);

    const overview = await monitoringOverview(f.adminCtx);
    expect(overview.organizations[0]!.checks[0]).toMatchObject({ availability7: 66.67, availability30: 66.67 });
    expect(Object.keys(JOBS)).toEqual(expect.arrayContaining(["monitoring.evaluate", "monitoring.cleanup"]));
  });
});
