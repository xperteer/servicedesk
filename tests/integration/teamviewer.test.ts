import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as settingsRoute } from "@/app/api/v1/admin/teamviewer/route";
import { contactCtx, workerCtx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { ConflictError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { decryptSecret } from "@/lib/secret-box";
import { createSession, SESSION_COOKIE } from "@/modules/auth/session";
import { getPortalTicket } from "@/modules/portal/service";
import { setTeamViewerSleep, summarizeConnections } from "@/modules/teamviewer/client";
import { listRemoteConnections, syncDirectConnections, ticketRemoteConnections, updateRemoteConnection } from "@/modules/teamviewer/direct-service";
import { createRemoteSessionSchema, teamViewerSettingsSchema, updateRemoteSessionSchema } from "@/modules/teamviewer/schemas";
import { createRemoteSession, getTeamViewerSettings, listRemoteSessions, syncRemoteSessions, TEAMVIEWER_TOKEN_PURPOSE, testTeamViewerConnection, updateRemoteSession, updateTeamViewerSettings } from "@/modules/teamviewer/service";
import { createTicketSchema } from "@/modules/tickets/schemas";
import { createTicket, getTimeline } from "@/modules/tickets/service";
import { createTimeEntry, deleteTimeEntry } from "@/modules/time/service";
import { JOBS } from "@/worker/jobs";
import { FakeTeamViewer } from "../support/fake-teamviewer";
import { html, seedFixtures, type Fixtures } from "./helpers";

let fake: FakeTeamViewer;
let f: Fixtures;
let ticketNumber: number;

beforeAll(async () => {
  fake = new FakeTeamViewer();
  await fake.start();
  process.env.TEAMVIEWER_API_BASE_URL = fake.origin;
  resetEnvCache();
  setTeamViewerSleep(async () => undefined);
});
afterAll(async () => {
  setTeamViewerSleep(undefined);
  delete process.env.TEAMVIEWER_API_BASE_URL;
  resetEnvCache();
  await fake.stop();
});
beforeEach(async () => {
  f = await seedFixtures();
  fake.reset();
  const ticket = await createTicket(
    f.agentCtx,
    createTicketSchema.parse({
      subject: "Service Layer 401",
      descriptionHtml: html("Vertraulicher Inhalt"),
      organizationId: f.orgA.id,
      contactId: f.contactA.id,
    }),
  );
  ticketNumber = ticket.number;
});

const configure = (enabled = true) => updateTeamViewerSettings(f.adminCtx, teamViewerSettingsSchema.parse({ token: fake.token, enabled }));
const start = (showInPortal = true) => createRemoteSession(f.agentCtx, String(ticketNumber), createRemoteSessionSchema.parse({ showInPortal }));

describe("Verwaltung → TeamViewer", () => {
  it("speichert das Token nur verschlüsselt und liefert es nie aus; nur Administratoren", async () => {
    await expect(getTeamViewerSettings(f.agentCtx)).rejects.toBeInstanceOf(ForbiddenError);
    const view = await configure();
    expect(view.enabled).toBe(true);
    expect(view.token).toMatchObject({
      stored: true,
      last4: fake.token.slice(-4),
    });
    const row = await prisma.teamViewerSettings.findUniqueOrThrow({
      where: { id: "default" },
    });
    expect(row.tokenEncrypted).not.toContain(fake.token);
    expect(decryptSecret(row.tokenEncrypted!, TEAMVIEWER_TOKEN_PURPOSE)).toBe(fake.token);
    expect(JSON.stringify(view)).not.toContain(fake.token);

    const { token } = await createSession({
      userId: f.admin.id,
      authMethod: "DEV",
    });
    const req = new NextRequest("http://localhost:3000/api/v1/admin/teamviewer", { headers: { cookie: `${SESSION_COOKIE}=${token}` } });
    const res = await settingsRoute(req, { params: Promise.resolve({}) });
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain(fake.token);

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "teamviewer.settings_update" },
    });
    expect(JSON.stringify(audit)).not.toContain(fake.token);

    // Entfernen schaltet aus.
    const removed = await updateTeamViewerSettings(f.adminCtx, teamViewerSettingsSchema.parse({ token: null }));
    expect(removed).toMatchObject({ enabled: false, token: { stored: false } });
    await expect(updateTeamViewerSettings(f.adminCtx, teamViewerSettingsSchema.parse({ enabled: true }))).rejects.toThrow(/Skript-Token/);
  });

  it("Verbindungstest: Anmeldung, Benutzer, Verbindungsberichte – legt keinen Servicefall an", async () => {
    await configure();
    fake.users = [{ id: "u777", email: "ADMIN@test.local", name: "Ada" }];
    const ok = await testTeamViewerConnection(f.adminCtx);
    expect(ok.ok).toBe(true);
    expect(ok.steps.map((s) => [s.step, s.ok])).toEqual([
      ["Skript-Token", true],
      ["Anmeldung", true],
      ["Ihr TeamViewer-Benutzer", true],
      ["Verbindungsberichte", true],
      ["Computerliste", true],
    ]);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: f.admin.id } })).teamViewerUserId).toBe("u777");
    expect(fake.sessions).toHaveLength(0);
    expect(fake.requests.some((r) => r.method !== "GET")).toBe(false);

    fake.reportsAllowed = false;
    const noReports = await testTeamViewerConnection(f.adminCtx);
    expect(noReports.ok).toBe(true);
    expect(noReports.steps.find((s) => s.step === "Verbindungsberichte")?.ok).toBeNull();
    expect((await getTeamViewerSettings(f.adminCtx)).reportsAvailable).toBe(false);

    fake.token = "anderes-token-0000000000";
    const bad = await testTeamViewerConnection(f.adminCtx);
    expect(bad.ok).toBe(false);
    expect(bad.steps.find((s) => s.step === "Anmeldung")?.message).toMatch(/401/);
  });
});

describe("Fernwartung am Ticket", () => {
  it("ohne Einrichtung: kein Knopf, Anlegen verweigert", async () => {
    const list = await listRemoteSessions(f.agentCtx, String(ticketNumber));
    expect(list).toMatchObject({ enabled: false, sessions: [] });
    await expect(start()).rejects.toBeInstanceOf(ConflictError);
    await configure(false);
    await expect(start()).rejects.toThrow(/ausgeschaltet/);
  });

  it("legt einen Servicefall an – nur Nummer, Betreff, Name und E-Mail gehen an TeamViewer; zugewiesen per E-Mail", async () => {
    await configure();
    fake.users = [{ id: "u42", email: "agent@test.local", name: "Ben" }];
    const session = await start();
    expect(session.code).toMatch(/^s\d{2}-\d{3}-\d{3}$/);
    expect(session.state).toBe("OPEN");
    expect(session.supporterLink).toMatch(/^https:\/\//);
    expect(session.endCustomerLink).toMatch(/^https:\/\//);
    expect(session.invitation.html).toContain(session.endCustomerLink);
    expect(session.invitation.html).toContain("Hallo Anna Albrecht");

    const post = fake.requests.find((r) => r.method === "POST")!;
    expect(post.body).toEqual({
      groupname: "ServiceDesk",
      description: `#${ticketNumber} Service Layer 401`,
      end_customer: { name: "Anna Albrecht", email: "anna@alpha.example" },
      assigned_userid: "u42",
    });
    expect(JSON.stringify(fake.requests)).not.toContain("Vertraulicher Inhalt");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: f.agent.id } })).teamViewerUserId).toBe("u42");

    // Kein E-Mail-Versand, keine Nachricht im Ticket: Der Link geht nur über Entwurf bzw. Portal hinaus.
    expect(
      await prisma.comment.count({
        where: { ticket: { number: ticketNumber } },
      }),
    ).toBe(1);
    expect(await prisma.mailMessage.count({ where: { direction: "OUTBOUND" } })).toBe(0);

    const timeline = await getTimeline(f.agentCtx, String(ticketNumber));
    expect(timeline.events.some((e) => e.action === "remote.create")).toBe(true);
  });

  it("englischer Ansprechpartner erhält eine englische Einladung; unbekannter Benutzer: Servicefall ohne Zuweisung", async () => {
    await configure();
    await prisma.contact.update({
      where: { id: f.contactA.id },
      data: { language: "EN" },
    });
    const session = await start();
    expect(session.invitation.language).toBe("EN");
    expect(session.invitation.html).toContain("Start remote support");
    expect(fake.requests.find((r) => r.method === "POST")!.body).not.toHaveProperty("assigned_userid");
    // Ohne Treffer wird nicht bei jedem Servicefall erneut gesucht.
    fake.requests.length = 0;
    await start();
    expect(fake.requests.filter((r) => r.path.startsWith("/api/v1/users"))).toHaveLength(0);
  });

  it("Grenze von TeamViewer (429) als verständliche Meldung; geschlossene Tickets und fremde Kunden gesperrt", async () => {
    await configure();
    fake.failNext({ path: "POST /api/v1/sessions", status: 429 });
    await expect(start()).rejects.toThrow(/10 neue Servicefälle je Stunde/);
    expect(await prisma.remoteSession.count()).toBe(0);

    const other = await createTicket(
      f.adminCtx,
      createTicketSchema.parse({
        subject: "Beta",
        descriptionHtml: html("x"),
        organizationId: f.orgB.id,
      }),
    );
    await expect(createRemoteSession(f.restrictedCtx, String(other.number), createRemoteSessionSchema.parse({}))).rejects.toBeInstanceOf(NotFoundError);

    await prisma.ticket.update({
      where: { number: ticketNumber },
      data: { status: "CLOSED" },
    });
    await expect(start()).rejects.toThrow(/geschlossene Tickets/);
  });

  it("Kundenportal zeigt den Link nur, solange freigegeben und offen; Beenden schließt in TeamViewer", async () => {
    await configure();
    const session = await start(true);
    const portal = contactCtx({
      id: f.contactA.id,
      organizationId: f.orgA.id,
      name: "Anna Albrecht",
      email: "anna@alpha.example",
      seesAllCompanyTickets: false,
    });
    const detail = await getPortalTicket(portal, ticketNumber);
    expect("remoteSupport" in detail && detail.remoteSupport.map((r) => r.link)).toEqual([session.endCustomerLink]);

    await updateRemoteSession(f.agentCtx, String(ticketNumber), session.id, updateRemoteSessionSchema.parse({ showInPortal: false }));
    const hidden = await getPortalTicket(portal, ticketNumber);
    expect("remoteSupport" in hidden && hidden.remoteSupport).toEqual([]);

    await updateRemoteSession(f.agentCtx, String(ticketNumber), session.id, updateRemoteSessionSchema.parse({ showInPortal: true }));
    const closed = await updateRemoteSession(f.agentCtx, String(ticketNumber), session.id, updateRemoteSessionSchema.parse({ close: true }));
    expect(closed.state).toBe("CLOSED");
    expect(closed.closedBy).toBe("Ben Agent");
    expect(fake.sessions[0]!.state).toBe("Closed");
    const after = await getPortalTicket(portal, ticketNumber);
    expect("remoteSupport" in after && after.remoteSupport).toEqual([]);
  });

  it("Abgleich: Verbindung aus dem Bericht → Verlauf und Zeitvorschlag; nie automatisch gebucht", async () => {
    await configure();
    const session = await start();
    const t0 = new Date(Date.now() - 50 * 60_000);
    fake.connections = [
      {
        session_code: session.code,
        start_date: t0.toISOString(),
        end_date: new Date(t0.getTime() + 20 * 60_000).toISOString(),
      },
      {
        session_code: session.code,
        start_date: new Date(t0.getTime() + 30 * 60_000).toISOString(),
        end_date: new Date(t0.getTime() + 44 * 60_000 + 10_000).toISOString(),
      },
      {
        session_code: "s99-999-999",
        start_date: t0.toISOString(),
        end_date: new Date().toISOString(),
      },
    ];
    const counts = await syncRemoteSessions(workerCtx());
    expect(counts).toMatchObject({ checked: 1, connected: 1, ended: 1 });
    const [view] = (await listRemoteSessions(f.agentCtx, String(ticketNumber))).sessions;
    expect(view!.connection).toMatchObject({ minutes: 35, count: 2 });
    expect(view!.timeSuggestion).toMatchObject({
      minutes: 35,
      source: "report",
    });
    expect(await prisma.timeEntry.count()).toBe(0);

    // Innerhalb von 2 Minuten nicht erneut abgefragt.
    expect(await syncRemoteSessions(workerCtx())).toEqual({});

    // In TeamViewer geschlossen → im ServiceDesk geschlossen.
    fake.sessions[0]!.state = "Closed";
    await prisma.remoteSession.updateMany({
      data: { lastSyncedAt: new Date(Date.now() - 10 * 60_000) },
    });
    expect(await syncRemoteSessions(workerCtx())).toMatchObject({ closed: 1 });
    const actions = (await getTimeline(f.agentCtx, String(ticketNumber))).events.map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["remote.create", "remote.connected", "remote.ended", "remote.close"]));
    expect(JOBS["teamviewer.sync"]).toBeDefined();
  });

  it("ohne Verbindungsberichte: Zeitvorschlag aus Anlegen bis Beenden", async () => {
    await configure();
    fake.reportsAllowed = false;
    const session = await start();
    await syncRemoteSessions(workerCtx());
    expect((await getTeamViewerSettings(f.adminCtx)).reportsAvailable).toBe(false);
    await prisma.remoteSession.update({
      where: { id: session.id },
      data: { createdAt: new Date(Date.now() - 25 * 60_000) },
    });
    const closed = await updateRemoteSession(f.agentCtx, String(ticketNumber), session.id, updateRemoteSessionSchema.parse({ close: true }));
    expect(closed.timeSuggestion).toMatchObject({
      minutes: 25,
      source: "servicedesk",
    });
  });

  it("Token ungültig: Abgleich bricht ab und meldet den Fehler", async () => {
    await configure();
    await start();
    fake.token = "neu-erzeugt-000000000000";
    const counts = await syncRemoteSessions(workerCtx());
    expect(counts).toMatchObject({ errors: 1 });
    expect((await getTeamViewerSettings(f.adminCtx)).lastSyncError).toMatch(/401/);
  });
});

describe("Direktverbindungen (ohne Servicefall)", () => {
  const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
  const open = (ctx = f.adminCtx) => listRemoteConnections(ctx, { status: "OPEN", mine: "0" });

  it("liest die Berichte ein, ordnet Kunde, Mitarbeiter und Ticket zu; bucht und gibt wieder frei", async () => {
    await configure();
    fake.users = [{ id: "u1", email: "agent@test.local", name: "Ben" }];
    const session = await start();
    fake.connections = [
      // Servicefall des ServiceDesk – steht schon am Ticket.
      { id: "c-own", session_code: session.code, start_date: at(200), end_date: at(180) },
      // Direkt, Gruppe heißt wie der Kunde (ohne Rechtsform).
      { id: "c-alpha", userid: "u1", deviceid: "d55", devicename: "SRV-ALPHA", groupname: "Alpha Maschinenbau", start_date: at(45), end_date: at(15), notes: "Druckertreiber" },
      // Zu kurz.
      { id: "c-kurz", userid: "u1", deviceid: "d55", devicename: "SRV-ALPHA", groupname: "Alpha Maschinenbau", start_date: at(60), end_date: at(59.5) },
      // Unbekanntes Gerät, läuft noch.
      { id: "c-laeuft", userid: "u1", deviceid: "d77", devicename: "PC-FREMD", start_date: at(10) },
      // Unbekanntes Gerät, beendet.
      { id: "c-fremd", userid: "u9", username: "Extern", deviceid: "d77", devicename: "PC-FREMD", start_date: at(50), end_date: at(40) },
    ];
    expect(await syncDirectConnections()).toMatchObject({ created: 2 });
    // Erneuter Lauf (Überlappung): nichts doppelt.
    expect(await syncDirectConnections()).toEqual({});

    const list = await open();
    expect(list.active).toBe(true);
    expect(list.connections).toHaveLength(2);
    const alpha = list.connections.find((c) => c.deviceName === "SRV-ALPHA")!;
    expect(alpha).toMatchObject({ minutes: 30, matchedBy: "GROUP", notes: "Druckertreiber", organization: { id: f.orgA.id }, user: { id: f.agent.id }, suggestedTicket: { number: ticketNumber } });
    const fremd = list.connections.find((c) => c.deviceName === "PC-FREMD")!;
    expect(fremd).toMatchObject({ organization: null, user: { id: null, name: "Extern" } });
    // Nur eigene: der Mitarbeiter sieht seine Verbindung; ohne Kundenzugriff bleibt die Liste leer.
    expect((await listRemoteConnections(f.agentCtx, { status: "OPEN", mine: "1" })).connections.map((c) => c.id)).toEqual([alpha.id]);
    expect((await listRemoteConnections(f.restrictedCtx, { status: "OPEN", mine: "0" })).connections.map((c) => c.id)).toEqual([alpha.id]);

    // Am Ticket: Vorschlag mit Tätigkeit; „Zeit buchen“ markiert die Verbindung.
    const atTicket = await ticketRemoteConnections(f.agentCtx, String(ticketNumber));
    expect(atTicket.connections[0]).toMatchObject({ id: alpha.id, suggestedHere: true, description: `Fernwartung (TeamViewer, SRV-ALPHA) zu #${ticketNumber}` });
    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { number: ticketNumber } });
    const entry = await createTimeEntry(f.agentCtx, { ticketId: ticket.id, serviceTypeId: f.support.id, workDate: "2026-11-09", durationMinutes: 30, description: atTicket.connections[0]!.description, remoteConnectionId: alpha.id });
    expect((await open()).connections.map((c) => c.id)).toEqual([fremd.id]);
    expect((await listRemoteConnections(f.adminCtx, { status: "BOOKED", mine: "0" })).connections[0]).toMatchObject({ id: alpha.id, bookedTicketNumber: ticketNumber });
    // Dieselbe Verbindung nicht zweimal buchen, nicht verwerfen.
    await expect(createTimeEntry(f.agentCtx, { ticketId: ticket.id, serviceTypeId: f.support.id, workDate: "2026-11-09", durationMinutes: 30, description: "Doppelt gebucht", remoteConnectionId: alpha.id })).rejects.toBeInstanceOf(ConflictError);
    await expect(updateRemoteConnection(f.adminCtx, alpha.id, { status: "IGNORED" })).rejects.toBeInstanceOf(ConflictError);
    // Buchung gelöscht: wieder offen.
    await deleteTimeEntry(f.agentCtx, entry.id);
    expect((await open()).connections.map((c) => c.id).sort()).toEqual([alpha.id, fremd.id].sort());
  });

  it("Zuordnung von Hand merkt sich das Gerät; Ignorieren und wieder öffnen; Kundenbeschränkung", async () => {
    await configure();
    fake.connections = [{ id: "c1", userid: "u9", deviceid: "d77", devicename: "PC-FREMD", start_date: at(50), end_date: at(40) }];
    await syncDirectConnections();
    const first = (await open()).connections[0]!;
    // Nicht zugeordnete Verbindungen sieht ein Mitarbeiter mit Kundenbeschränkung nicht.
    await expect(updateRemoteConnection(f.restrictedCtx, first.id, { status: "IGNORED" })).rejects.toBeInstanceOf(NotFoundError);
    await updateRemoteConnection(f.adminCtx, first.id, { organizationId: f.orgB.id });
    expect((await open()).connections[0]).toMatchObject({ organization: { id: f.orgB.id }, matchedBy: "MANUAL" });

    fake.connections.push({ id: "c2", userid: "u9", deviceid: "d77", devicename: "PC-FREMD", start_date: at(30), end_date: at(20) });
    await syncDirectConnections();
    const second = (await open()).connections.find((c) => c.id !== first.id)!;
    expect(second).toMatchObject({ organization: { id: f.orgB.id }, matchedBy: "DEVICE" });

    await updateRemoteConnection(f.adminCtx, second.id, { status: "IGNORED" });
    expect((await open()).connections.map((c) => c.id)).toEqual([first.id]);
    await updateRemoteConnection(f.adminCtx, second.id, { status: "OPEN" });
    expect((await open()).connections).toHaveLength(2);
  });

  it("ohne Verbindungsberichte (Lizenz) oder ausgeschaltet: keine Erfassung", async () => {
    await configure();
    fake.reportsAllowed = false;
    fake.connections = [{ id: "c1", deviceid: "d1", devicename: "X", start_date: at(50), end_date: at(40) }];
    expect(await syncDirectConnections()).toEqual({ errors: 1 });
    expect((await open()).active).toBe(false);
    fake.reportsAllowed = true;
    await prisma.teamViewerSettings.update({ where: { id: "default" }, data: { reportsAvailable: true } });
    await updateTeamViewerSettings(f.adminCtx, teamViewerSettingsSchema.parse({ directConnections: false }));
    expect(await syncDirectConnections()).toEqual({});
    expect((await open()).connections).toHaveLength(0);
  });
});

describe("summarizeConnections", () => {
  it("summiert, rundet auf und erkennt laufende Verbindungen", () => {
    const now = new Date("2026-10-24T12:00:00Z");
    expect(summarizeConnections([], now)).toBeNull();
    expect(
      summarizeConnections(
        [
          {
            start: new Date("2026-10-24T11:00:00Z"),
            end: new Date("2026-10-24T11:00:20Z"),
          },
        ],
        now,
      ),
    ).toMatchObject({ minutes: 1, count: 1 });
    expect(summarizeConnections([{ start: new Date("2026-10-24T11:50:00Z"), end: null }], now)).toMatchObject({ minutes: 10, endedAt: null });
  });
});
