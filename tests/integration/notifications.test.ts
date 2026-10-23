import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { processNotificationDeliveries } from "@/modules/notifications/deliver";
import { getNotificationSettings, listNotifications, notify, sendTestNotification, subscribePush, updateNotificationSettings } from "@/modules/notifications/service";
import { notificationSettingsSchema } from "@/modules/notifications/preferences";
import { createTicketSchema } from "@/modules/tickets/schemas";
import { createTicket, updateTicket } from "@/modules/tickets/service";
import { dispatchOutbox } from "@/worker/jobs";
import { POST as subscribeRoute } from "@/app/api/v1/me/push-subscriptions/route";
import { DELETE as unsubscribeRoute } from "@/app/api/v1/me/push-subscriptions/[id]/route";
import { GET as settingsGet, PUT as settingsPut } from "@/app/api/v1/me/notification-settings/route";
import { POST as testRoute } from "@/app/api/v1/me/notifications/test/route";
import type { FakeGraph } from "../support/fake-graph";
import { FakePushService, vapidTestKeys, type FakeDevice } from "../support/fake-push";
import { callRoute } from "./api-helpers";
import { html, seedFixtures, type Fixtures } from "./helpers";
import { createMailbox, disableMail, startFakeGraph, stopFakeGraph } from "./mail-helpers";

let f: Fixtures;
let push: FakePushService;
const PUSH_KEYS = vapidTestKeys();

const enablePush = () => {
  Object.assign(process.env, PUSH_KEYS);
  resetEnvCache();
};
const disablePushEnv = () => {
  for (const key of Object.keys(PUSH_KEYS)) delete process.env[key];
  resetEnvCache();
};

beforeAll(async () => {
  push = new FakePushService();
  await push.start();
});
afterAll(async () => {
  disablePushEnv();
  await push.stop();
});
beforeEach(async () => {
  f = await seedFixtures();
  push.received.length = 0;
  push.statusFor.clear();
  enablePush();
});
afterEach(() => disablePushEnv());

const register = async (user: { id: string; email: string; name: string; role: "ADMIN" | "AGENT" }, device: FakeDevice) =>
  subscribePush({ actorType: "USER", user, scope: { kind: "all" } }, { endpoint: device.endpoint, keys: device.keys }, "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1");
const ticketFor = (orgId: string, overrides: object = {}) => createTicket(f.adminCtx, createTicketSchema.parse({ subject: "Server startet nicht", descriptionHtml: html("Seit dem Update."), organizationId: orgId, ...overrides }));

describe("Web Push", () => {
  it("stellt eine Zuweisung im Worker zu: verschlüsselt, mit VAPID, nur Titel, Ticketnummer, Betreff und Link", async () => {
    const device = push.device();
    const saved = await register(f.agent, device);
    expect(saved.label).toBe("Safari auf iPhone");
    const ticket = await ticketFor(f.orgA.id);
    await updateTicket(f.adminCtx, ticket.id, { assigneeId: f.agent.id });
    await dispatchOutbox();

    const pending = await prisma.notification.findFirstOrThrow({ where: { userId: f.agent.id, type: "TICKET_ASSIGNED" } });
    expect(pending).toMatchObject({ pushStatus: "PENDING", emailStatus: null, inApp: true });
    expect(push.received).toHaveLength(0); // nie im Anfrage- oder Outbox-Prozess

    const result = await processNotificationDeliveries();
    expect(result.push).toBe(1);
    const [received] = push.for(device);
    expect(received!.headers.urgency).toBe("normal");
    expect(received!.headers.ttl).toBe("3600");
    expect(push.decrypt(received!, device)).toEqual({ title: "Ihnen wurde ein Ticket zugewiesen", body: `#${ticket.number} Server startet nicht`, url: `/tickets/${ticket.number}`, tag: `sd-ticket-${ticket.number}` });
    expect(await prisma.notification.findUniqueOrThrow({ where: { id: pending.id } })).toMatchObject({ pushStatus: "SENT", deliverAfter: null });
    expect((await prisma.pushSubscription.findUniqueOrThrow({ where: { id: saved.id } })).lastSuccessAt).not.toBeNull();
    // Ein zweiter Lauf stellt nichts erneut zu.
    await processNotificationDeliveries();
    expect(push.received).toHaveLength(1);
  });

  it("entfernt abgemeldete Geräte (410) und behält die übrigen", async () => {
    const gone = push.device("weg");
    const alive = push.device("da");
    await register(f.agent, gone);
    await register(f.agent, alive);
    push.statusFor.set("weg", 410);
    const ticket = await ticketFor(f.orgA.id);
    await notify(prisma, { userId: f.agent.id, type: "MENTION", title: "Erwähnung", ticketId: ticket.id });
    await processNotificationDeliveries();
    expect(await prisma.pushSubscription.count({ where: { userId: f.agent.id } })).toBe(1);
    expect(await prisma.pushSubscription.findFirst({ where: { endpoint: gone.endpoint } })).toBeNull();
    expect(await prisma.auditLog.count({ where: { action: "push.unsubscribe" } })).toBe(1);
    expect((await prisma.notification.findFirstOrThrow({ where: { type: "MENTION" } })).pushStatus).toBe("SENT");
  });

  it("prüft den Zugriff erst bei der Zustellung: kein Push nach Entzug des Kundenzugriffs oder im Papierkorb", async () => {
    const device = push.device();
    await register(f.restricted, device);
    const ticket = await ticketFor(f.orgA.id);
    await notify(prisma, { userId: f.restricted.id, type: "MENTION", title: "Erwähnung", ticketId: ticket.id });
    // Zugriff vor der Zustellung entzogen.
    await prisma.userOrganizationAccess.deleteMany({ where: { userId: f.restricted.id } });
    await processNotificationDeliveries();
    expect(push.received).toHaveLength(0);
    expect(await prisma.notification.findFirstOrThrow({ where: { userId: f.restricted.id } })).toMatchObject({ pushStatus: "SKIPPED", deliveryNote: "Kein Zugriff mehr auf das Ticket" });
  });

  it("Ruhezeit: keine Push-Nachricht – außer bei Dringendem, wenn gewünscht", async () => {
    const device = push.device();
    await register(f.agent, device);
    const agentCtx = f.agentCtx;
    await updateNotificationSettings(agentCtx, notificationSettingsSchema.parse({ channels: {}, quietHoursEnabled: true, quietStartMinutes: 20 * 60, quietEndMinutes: 7 * 60, quietWeekends: false, urgentBypassesQuiet: true, timezone: "Europe/Berlin" }));
    const normal = await ticketFor(f.orgA.id);
    const urgent = await ticketFor(f.orgA.id, { priority: "URGENT", subject: "Produktion steht" });
    const night = new Date("2026-10-27T21:30:00Z"); // 22:30 Berlin
    await notify(prisma, { userId: f.agent.id, type: "MENTION", title: "Normal", ticketId: normal.id }, night);
    await notify(prisma, { userId: f.agent.id, type: "MENTION", title: "Dringend", ticketId: urgent.id }, night);
    await processNotificationDeliveries(night);
    expect(push.received).toHaveLength(1);
    expect(push.decrypt(push.received[0]!, device)).toMatchObject({ title: "Dringend" });
    expect(push.received[0]!.headers.urgency).toBe("high");
    expect(await prisma.notification.findFirstOrThrow({ where: { title: "Normal" } })).toMatchObject({ pushStatus: "SKIPPED", deliveryNote: "Ruhezeit" });
    // In der Glocke steht trotzdem alles.
    expect((await listNotifications(agentCtx)).items.map((n) => n.title).sort()).toEqual(["Dringend", "Normal"]);
  });

  it("Kanäle je Art: ohne „In der Anwendung“ nicht in der Glocke, ohne Push kein Versand; Test geht über alle Kanäle", async () => {
    const device = push.device();
    await register(f.agent, device);
    const view = await getNotificationSettings(f.agentCtx);
    expect(view.channels.TICKET_ASSIGNED).toEqual({ inApp: true, push: true, email: false });
    expect(view.channels.TICKET_CREATED_BY_EMAIL).toEqual({ inApp: true, push: false, email: false });
    await updateNotificationSettings(f.agentCtx, notificationSettingsSchema.parse({ ...view, channels: { ...view.channels, MENTION: { inApp: false, push: false, email: false } } }));
    const ticket = await ticketFor(f.orgA.id);
    await notify(prisma, { userId: f.agent.id, type: "MENTION", title: "Still", ticketId: ticket.id });
    expect((await listNotifications(f.agentCtx)).items).toHaveLength(0);
    expect(await prisma.notification.findFirstOrThrow({ where: { title: "Still" } })).toMatchObject({ inApp: false, pushStatus: null, deliverAfter: null });

    const test = await callRoute(testRoute, f.agent, { method: "POST", body: {} });
    expect(test.status).toBe(202);
    expect(test.json).toEqual({ devices: 1, email: false });
    await processNotificationDeliveries();
    expect(push.decrypt(push.for(device)[0]!, device)).toMatchObject({ title: "Testbenachrichtigung", url: "/profile" });
  });

  it("API: nur bekannte Push-Dienste (bzw. localhost außerhalb der Produktion), eigene Geräte, Einstellungen mit Zod", async () => {
    const device = push.device();
    const bad = await callRoute(subscribeRoute, f.agent, { method: "POST", body: { endpoint: "https://intern.example/hook", keys: device.keys } });
    expect(bad.status).toBe(400);
    const wrongKey = await callRoute(subscribeRoute, f.agent, { method: "POST", body: { endpoint: device.endpoint, keys: { p256dh: "A".repeat(87), auth: "kurz-aber-lang-genug" } } });
    expect(wrongKey.status).toBe(400);
    const ok = await callRoute(subscribeRoute, f.agent, { method: "POST", body: { endpoint: device.endpoint, keys: device.keys }, headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36" } });
    expect(ok.status).toBe(201);
    expect(ok.json.label).toBe("Chrome auf Windows");
    // Dasselbe Gerät mit anderem Benutzer: gehört danach nur noch dem neuen.
    await callRoute(subscribeRoute, f.admin, { method: "POST", body: { endpoint: device.endpoint, keys: device.keys } });
    expect(await prisma.pushSubscription.findFirstOrThrow({ where: { endpoint: device.endpoint } })).toMatchObject({ userId: f.admin.id });
    expect((await callRoute(unsubscribeRoute, f.agent, { method: "DELETE", params: { id: ok.json.id } })).status).toBe(404);

    const settings = await callRoute(settingsGet, f.agent);
    expect(settings.json.push).toEqual({ available: true, publicKey: PUSH_KEYS.WEB_PUSH_VAPID_PUBLIC_KEY });
    const invalid = await callRoute(settingsPut, f.agent, { method: "PUT", body: { ...settings.json, quietStartMinutes: 2000 } });
    expect(invalid.status).toBe(400);
    const saved = await callRoute(settingsPut, f.agent, { method: "PUT", body: { channels: { CUSTOMER_REPLY: { inApp: true, push: false, email: true } }, quietHoursEnabled: true, quietStartMinutes: 1200, quietEndMinutes: 420, quietWeekends: true, urgentBypassesQuiet: false, timezone: "Europe/Berlin" } });
    expect(saved.status).toBe(200);
    expect(saved.json.channels.CUSTOMER_REPLY).toEqual({ inApp: true, push: false, email: true });
    expect(saved.json.channels.MENTION).toEqual({ inApp: true, push: true, email: false });
  });

  it("ohne VAPID-Schlüssel ausgeschaltet: keine Registrierung, kein Vormerken", async () => {
    disablePushEnv();
    const device = push.device();
    const res = await callRoute(subscribeRoute, f.agent, { method: "POST", body: { endpoint: device.endpoint, keys: device.keys } });
    expect(res.status).toBe(409);
    expect(res.json.error.code).toBe("push_disabled");
    const ticket = await ticketFor(f.orgA.id);
    await notify(prisma, { userId: f.agent.id, type: "MENTION", title: "Ohne Push", ticketId: ticket.id });
    expect(await prisma.notification.findFirstOrThrow({ where: { title: "Ohne Push" } })).toMatchObject({ pushStatus: null, deliverAfter: null });
  });
});

describe("E-Mail an Mitarbeiter", () => {
  let graph: FakeGraph;
  beforeAll(async () => {
    graph = await startFakeGraph();
  });
  afterAll(async () => {
    await stopFakeGraph(graph);
  });
  beforeEach(async () => {
    graph.directMails.length = 0;
    graph.sent.length = 0;
    disableMail();
    const { pointAppAtFakeGraph } = await import("./mail-helpers");
    pointAppAtFakeGraph(graph);
  });

  it("sendet über sendMail aus dem Support-Postfach – getrennt vom Versand an Kunden, ohne Nachricht im Ticket", async () => {
    await createMailbox(graph);
    const view = await getNotificationSettings(f.agentCtx);
    expect(view.email).toEqual({ available: true, address: "agent@test.local" });
    await updateNotificationSettings(f.agentCtx, notificationSettingsSchema.parse({ ...view, channels: { ...view.channels, TICKET_ASSIGNED: { inApp: true, push: false, email: true } } }));
    const ticket = await ticketFor(f.orgA.id, { subject: "Rechnungslauf <bricht> ab" });
    await updateTicket(f.adminCtx, ticket.id, { assigneeId: f.agent.id });
    await dispatchOutbox();
    expect(graph.directMails).toHaveLength(0);
    const result = await processNotificationDeliveries();
    expect(result.email).toBe(1);
    const [mail] = graph.directMails;
    expect(mail).toMatchObject({ to: ["agent@test.local"], subject: `ServiceDesk: Ihnen wurde ein Ticket zugewiesen – #${ticket.number} Rechnungslauf <bricht> ab`, saveToSentItems: false });
    expect(mail!.bodyHtml).toContain("Rechnungslauf &lt;bricht&gt; ab");
    expect(mail!.bodyHtml).toContain(`http://localhost:3000/tickets/${ticket.number}`);
    expect(mail!.headers).toEqual(expect.arrayContaining([expect.objectContaining({ name: "x-servicedesk-message" }), { name: "x-auto-response-suppress", value: "All" }]));
    // Kein Ticketverlauf, keine ausgehende E-Mail an Kunden, kein Entwurf im Postfach.
    expect(await prisma.mailMessage.count()).toBe(0);
    expect(graph.drafts()).toHaveLength(0);
    expect(await prisma.notification.findFirstOrThrow({ where: { type: "TICKET_ASSIGNED" } })).toMatchObject({ emailStatus: "SENT" });
  });

  it("pausierte Anbindung oder Graph-Fehler: kein Versand, vorübergehende Fehler werden wiederholt", async () => {
    const mailbox = await createMailbox(graph);
    await prisma.mailbox.update({ where: { id: mailbox.id }, data: { isActive: false } });
    const ticket = await ticketFor(f.orgA.id);
    const r1 = await sendTestNotification(f.agentCtx);
    expect(r1.email).toBe(true);
    await processNotificationDeliveries();
    expect(graph.directMails).toHaveLength(0);
    expect(await prisma.notification.findFirstOrThrow({ where: { type: "TEST" } })).toMatchObject({ emailStatus: "SKIPPED", deliveryNote: "E-Mail-Anbindung pausiert" });

    await prisma.mailbox.update({ where: { id: mailbox.id }, data: { isActive: true } });
    await updateNotificationSettings(f.agentCtx, notificationSettingsSchema.parse({ ...(await getNotificationSettings(f.agentCtx)), channels: { MENTION: { inApp: true, push: false, email: true } } }));
    graph.failNext({ method: "POST", path: /\/sendMail$/, status: 503, times: 1 });
    const now = new Date();
    await notify(prisma, { userId: f.agent.id, type: "MENTION", title: "Erwähnung", ticketId: ticket.id }, now);
    await processNotificationDeliveries(now);
    const row = await prisma.notification.findFirstOrThrow({ where: { type: "MENTION" } });
    expect(row.emailStatus).toBe("PENDING");
    expect(row.deliverAfter!.getTime()).toBeGreaterThan(now.getTime());
    await processNotificationDeliveries(new Date(now.getTime() + 6 * 60_000));
    expect(graph.directMails).toHaveLength(1);
  });
});
