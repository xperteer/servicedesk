import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as healthRoute } from "@/app/api/health/route";
import { GET as settingsRoute, PATCH as settingsPatchRoute } from "@/app/api/v1/admin/mail/settings/route";
import { DELETE as adminTemplateDeleteRoute, PATCH as adminTemplatePatchRoute } from "@/app/api/v1/admin/reply-templates/[id]/route";
import { GET as adminTemplatesRoute, POST as adminTemplateCreateRoute } from "@/app/api/v1/admin/reply-templates/route";
import { GET as inboxRoute } from "@/app/api/v1/mail/inbox/route";
import { POST as assignRoute } from "@/app/api/v1/mail/messages/[id]/assign/route";
import { POST as ignoreRoute } from "@/app/api/v1/mail/messages/[id]/ignore/route";
import { POST as reprocessRoute } from "@/app/api/v1/mail/messages/[id]/reprocess/route";
import { POST as retryRoute } from "@/app/api/v1/mail/messages/[id]/retry/route";
import { GET as messageRoute } from "@/app/api/v1/mail/messages/[id]/route";
import { GET as outboxRoute } from "@/app/api/v1/mail/outbox/route";
import { GET as statusRoute } from "@/app/api/v1/mail/status/route";
import { POST as testRoute } from "@/app/api/v1/mail/test/route";
import { GET as templatesRoute } from "@/app/api/v1/reply-templates/route";
import { GET as timelineRoute } from "@/app/api/v1/tickets/[id]/timeline/route";
import { POST as commentsRoute } from "@/app/api/v1/tickets/[id]/comments/route";
import { GET as ticketMailRoute } from "@/app/api/v1/tickets/[id]/mail/route";
import { PATCH as ticketRoute } from "@/app/api/v1/tickets/[id]/route";
import { prisma } from "@/lib/db";
import { ConflictError, ForbiddenError, MailDisabledError, MailServiceError, NotFoundError, ValidationError } from "@/lib/errors";
import { getAttachmentFile } from "@/modules/attachments/service";
import { createSession, SESSION_COOKIE } from "@/modules/auth/session";
import { getMailSettings, getMailStatus, testMailConnection, updateMailSettings } from "@/modules/mail/admin";
import { getTicketMailInfo } from "@/modules/mail/compose";
import { syncMailbox } from "@/modules/mail/inbound";
import { listOutboundMessages, retryOutboundMail, sendQueuedMail, setOutboundSleep } from "@/modules/mail/outbound";
import { assignMailSchema, replyTemplateSchema } from "@/modules/mail/schemas";
import { createReplyTemplate, deleteReplyTemplate, listActiveReplyTemplates, listReplyTemplates, updateReplyTemplate } from "@/modules/mail/templates";
import { assignMailMessage, getMailMessage, ignoreMailMessage, listTriageMessages, reprocessMailMessage } from "@/modules/mail/triage";
import { listNotifications } from "@/modules/notifications/service";
import { createContact, updateContact } from "@/modules/organizations/service";
import { addComment, createTicket, getTicket, getTimeline, updateTicket } from "@/modules/tickets/service";
import { JOBS } from "@/worker/jobs";
import type { FakeGraph } from "../support/fake-graph";
import { seedFixtures, type Fixtures } from "./helpers";
import { createMailbox, disableMail, notificationsOf, PNG, publicReply, startFakeGraph, stopFakeGraph, ticketInput, pointAppAtFakeGraph } from "./mail-helpers";

let fake: FakeGraph;
let f: Fixtures;

beforeAll(async () => {
  fake = await startFakeGraph();
  setOutboundSleep(async () => undefined);
});
afterAll(async () => {
  setOutboundSleep(undefined);
  await stopFakeGraph(fake);
});
beforeEach(async () => {
  f = await seedFixtures();
  await prisma.organization.update({ where: { id: f.orgA.id }, data: { domains: ["alpha.example"] } });
  pointAppAtFakeGraph(fake);
  fake.messages.clear();
  fake.sent.length = 0;
  fake.clearFailures();
  fake.forbidden = false;
  fake.tokenRoles = ["Mail.ReadWrite", "Mail.Send"];
  fake.clientSecret = "fake-secret-für-tests";
  fake.resetLog();
  await createMailbox(fake);
});

const sync = async () => {
  const result = await syncMailbox();
  expect(result.state, result.error).toBe("ok");
  return result.counts;
};
const assign = (input: unknown) => assignMailSchema.parse(input);

async function unassignedMail(overrides: Partial<Parameters<FakeGraph["deliver"]>[0]> = {}) {
  const delivered = fake.deliver({
    from: { address: "Carla.Neu@gamma-werke.example", name: "Carla Neu" },
    cc: ["technik@gamma-werke.example"],
    subject: "Anfrage Schnittstelle",
    html: '<p>Guten Tag, anbei unser Logo <img src="cid:logo-1" alt="Logo"> und das Lastenheft.</p>',
    attachments: [
      { name: "logo.png", contentType: "image/png", isInline: true, contentId: "logo-1", data: PNG },
      { name: "lastenheft.txt", data: Buffer.from("Anforderungen an die Schnittstelle") },
    ],
    ...overrides,
  });
  await sync();
  const row = await prisma.mailMessage.findFirstOrThrow({ where: { graphId: delivered.id } });
  expect(row.status).toBe("UNASSIGNED");
  return { delivered, row };
}

async function request<P extends Record<string, string>>(route: (req: NextRequest, ctx: { params: Promise<P> }) => Promise<Response>, user: { id: string } | null, options: { method?: string; url?: string; body?: unknown; params?: P } = {}) {
  const token = user ? (await createSession({ userId: user.id, authMethod: "DEV" })).token : null;
  const req = new NextRequest(options.url ?? "http://localhost:3000/api/v1/x", {
    method: options.method ?? "GET",
    headers: { ...(token ? { cookie: `${SESSION_COOKIE}=${token}` } : {}), ...(options.body !== undefined ? { "content-type": "application/json", origin: "http://localhost:3000" } : {}) },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const res = await route(req, { params: Promise.resolve(options.params ?? ({} as P)) });
  return { status: res.status, json: res.status === 204 ? null : ((await res.json()) as Record<string, unknown>) };
}

describe("Zuordnungsliste für E-Mails ohne Kunden", () => {
  it("zeigt nicht zugeordnete E-Mails nur Benutzern mit vollem Kundenumfang", async () => {
    const { row } = await unassignedMail();
    const list = await listTriageMessages(f.agentCtx, { status: "UNASSIGNED", limit: 50 });
    expect(list.items).toMatchObject([{ id: row.id, from: { address: "carla.neu@gamma-werke.example", name: "Carla Neu" }, subject: "Anfrage Schnittstelle", status: "UNASSIGNED", hasAttachments: true }]);
    expect(list.items[0]!.preview).toContain("Guten Tag");
    expect(list.items[0]!.statusReason).toBe("Der Absender ist keinem Kunden zugeordnet.");
    expect(list.nextCursor).toBeNull();
    expect((await listTriageMessages(f.adminCtx, { status: "IGNORED", limit: 50 })).items).toEqual([]);

    const detail = await getMailMessage(f.agentCtx, row.id);
    expect(detail).toMatchObject({ direction: "INBOUND", status: "UNASSIGNED", ticket: null, cc: [{ address: "technik@gamma-werke.example" }], suggestions: { senderDomain: "gamma-werke.example", senderDomainIsPublic: false, organizations: [] } });
    // Ohne Zuordnung sind keine Anhänge geladen: das eingebettete Bild erscheint als Text.
    expect(detail.bodyHtml).toContain("[Bild: Logo]");
    expect(detail.headers["message-id"]).toBe(row.internetMessageId);

    // Eingeschränkte Benutzer: Liste verboten, einzelne E-Mail „nicht vorhanden“, keine Benachrichtigung, Zähler 0.
    await expect(listTriageMessages(f.restrictedCtx, { status: "UNASSIGNED", limit: 50 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(getMailMessage(f.restrictedCtx, row.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(assignMailMessage(f.restrictedCtx, row.id, assign({ organizationId: f.orgA.id }))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(ignoreMailMessage(f.restrictedCtx, row.id, {})).rejects.toBeInstanceOf(ForbiddenError);
    await expect(reprocessMailMessage(f.restrictedCtx, row.id)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await getMailStatus(f.restrictedCtx)).counts.unassigned).toBe(0);
    expect((await getMailStatus(f.agentCtx)).counts.unassigned).toBe(1);
    expect((await listNotifications(f.agentCtx)).items).toMatchObject([{ type: "MAIL_UNASSIGNED", ticketNumber: null, mailMessageId: row.id }]);
    // Verliert ein Benutzer den vollen Kundenumfang, sieht er auch die alten Meldungen nicht mehr.
    await prisma.notification.create({ data: { userId: f.restricted.id, type: "MAIL_UNASSIGNED", title: "E-Mail ohne Kundenzuordnung", body: "geheim", mailMessageId: row.id } });
    expect((await listNotifications(f.restrictedCtx)).items).toEqual([]);

    // Dasselbe über die HTTP-Schicht.
    expect((await request(inboxRoute, f.restricted, { url: "http://localhost:3000/api/v1/mail/inbox?status=UNASSIGNED" })).status).toBe(403);
    const viaApi = await request(inboxRoute, f.agent, { url: "http://localhost:3000/api/v1/mail/inbox?status=UNASSIGNED&limit=10" });
    expect(viaApi.status).toBe(200);
    expect((viaApi.json!.items as unknown[]).length).toBe(1);
    expect((await request(inboxRoute, f.agent, { url: "http://localhost:3000/api/v1/mail/inbox?status=KAPUTT" })).status).toBe(400);
  });

  it("blättert seitenweise durch die Liste", async () => {
    for (let i = 1; i <= 5; i++) fake.deliver({ from: `p${i}@unbekannt.example`, subject: `Mail ${i}`, html: "<p>x</p>", receivedAt: new Date(Date.now() - (10 - i) * 60_000) });
    await sync();
    const first = await listTriageMessages(f.adminCtx, { status: "UNASSIGNED", limit: 2 });
    expect(first.items.map((m) => m.subject)).toEqual(["Mail 5", "Mail 4"]);
    const second = await listTriageMessages(f.adminCtx, { status: "UNASSIGNED", limit: 2, cursor: first.nextCursor! });
    expect(second.items.map((m) => m.subject)).toEqual(["Mail 3", "Mail 2"]);
    const third = await listTriageMessages(f.adminCtx, { status: "UNASSIGNED", limit: 2, cursor: second.nextCursor! });
    expect(third.items.map((m) => m.subject)).toEqual(["Mail 1"]);
    expect(third.nextCursor).toBeNull();
  });

  it("ordnet eine E-Mail einem Kunden zu: neues Ticket, neuer Ansprechpartner, Kundendomain – Anhänge werden jetzt geladen", async () => {
    const { delivered, row } = await unassignedMail();
    expect(await prisma.attachment.count()).toBe(0);
    const gamma = await prisma.organization.create({ data: { name: "Gamma Werke KG" } });

    const result = await assignMailMessage(f.agentCtx, row.id, assign({ organizationId: gamma.id, newContact: { firstName: "Carla", lastName: "Neu", position: "IT-Leitung" }, addDomain: true }));
    expect(result).toMatchObject({ createdTicket: true, alreadyAssigned: false });
    const ticket = await getTicket(f.agentCtx, result.ticketId);
    expect(ticket).toMatchObject({ channel: "EMAIL", subject: "Anfrage Schnittstelle", ccEmails: ["technik@gamma-werke.example"], organization: { id: gamma.id } });
    expect(ticket.contact).toMatchObject({ name: "Carla Neu", email: "carla.neu@gamma-werke.example", position: "IT-Leitung" });
    const gammaAfter = await prisma.organization.findUniqueOrThrow({ where: { id: gamma.id } });
    expect(gammaAfter.domains).toEqual(["gamma-werke.example"]);
    // Die neue Domain fordert die Logosuche nur an – erledigt wird sie später vom Worker, nie im E-Mail-Eingang.
    expect(gammaAfter.logoFetchRequestedAt).not.toBeNull();
    expect(gammaAfter.logoCheckedAt).toBeNull();

    const { comments, events } = await getTimeline(f.agentCtx, ticket.id);
    expect(comments[0]!.attachments.map((a) => a.fileName)).toEqual(["logo.png", "lastenheft.txt"]);
    expect(comments[0]!.bodyHtml).toContain(`<img src="/api/v1/attachments/${comments[0]!.attachments[0]!.id}?inline=1" alt="Logo" />`);
    expect(comments[0]!.mail).toMatchObject({ direction: "INBOUND", messageId: row.id });
    expect(events.map((e) => e.action)).toEqual(expect.arrayContaining(["ticket.create", "mail.assign"]));
    expect(events.find((e) => e.action === "mail.assign")).toMatchObject({ actorName: "Ben Agent", metadata: { domainAdded: "gamma-werke.example", result: "Neues Ticket" } });
    const file = await getAttachmentFile(f.agentCtx, comments[0]!.attachments[0]!.id);
    expect(Buffer.from(await new Response(file.stream).arrayBuffer()).equals(PNG)).toBe(true);

    expect(await prisma.mailMessage.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: "PROCESSED", ticketId: ticket.id, organizationId: gamma.id, statusReason: null });
    expect(fake.messages.get(delivered.id)!.isRead).toBe(true);
    // Audit: Ansprechpartner, Kundendomain und Zuordnung – alle durch den Mitarbeiter.
    const actions = (await prisma.auditLog.findMany({ where: { actorUserId: f.agent.id }, orderBy: { at: "asc" } })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["organization.update", "contact.create", "ticket.create", "mail.receive", "mail.assign"]));
    // Die offenen Meldungen zur E-Mail sind erledigt; der Zuordnende selbst erhält keine „Neues Ticket“-Meldung.
    expect(await prisma.notification.count({ where: { mailMessageId: row.id, readAt: null } })).toBe(0);
    expect((await notificationsOf(f.agent.id)).map((n) => n.type)).toEqual(["MAIL_UNASSIGNED"]);
    expect((await notificationsOf(f.admin.id)).map((n) => n.type)).toEqual(["MAIL_UNASSIGNED", "TICKET_CREATED_BY_EMAIL"]);

    // Wiederholbar: derselbe Aufruf liefert dasselbe Ticket; ein anderes Ziel wird abgelehnt.
    await expect(assignMailMessage(f.agentCtx, row.id, assign({ organizationId: gamma.id }))).resolves.toMatchObject({ ticketId: ticket.id, alreadyAssigned: true });
    await expect(assignMailMessage(f.agentCtx, row.id, assign({ organizationId: f.orgA.id }))).rejects.toBeInstanceOf(ConflictError);
    expect(await prisma.ticket.count()).toBe(1);

    // Künftige E-Mails der Domain werden automatisch zugeordnet; Antworten finden das Ticket.
    fake.deliver({ from: "kollege@gamma-werke.example", subject: `AW: Anfrage Schnittstelle [SD-${ticket.number}]`, html: "<p>Ergänzung</p>" });
    expect(await sync()).toMatchObject({ replies: 1, unassigned: 0 });
  });

  it("ordnet eine E-Mail einem bestehenden Ticket zu und prüft die Eingaben", async () => {
    const { row } = await unassignedMail({ from: "privat.anna@gmail.com", cc: ["mitleser@fremd.example"] });
    const t = await createTicket(f.agentCtx, ticketInput(f));
    const closed = await createTicket(f.agentCtx, ticketInput(f, { subject: "Geschlossen" }));
    await updateTicket(f.agentCtx, closed.id, { status: "CLOSED" });

    // Freemail-Domains lassen sich keinem Kunden hinterlegen; Domains anderer Kunden auch nicht.
    await expect(assignMailMessage(f.agentCtx, row.id, assign({ organizationId: f.orgA.id, addDomain: true }))).rejects.toThrow(/gmail\.com ist eine öffentliche E-Mail-Domain/);
    await expect(assignMailMessage(f.agentCtx, row.id, assign({ ticketId: closed.id }))).rejects.toBeInstanceOf(ConflictError);
    await expect(assignMailMessage(f.agentCtx, row.id, assign({ ticketId: "99999" }))).rejects.toBeInstanceOf(NotFoundError);
    await expect(assignMailMessage(f.agentCtx, row.id, assign({ organizationId: f.orgA.id, contactId: f.contactB.id }))).rejects.toBeInstanceOf(ValidationError);
    expect(assignMailSchema.safeParse({ organizationId: f.orgA.id, contactId: f.contactA.id, newContact: { lastName: "X" } }).success).toBe(false);
    expect(assignMailSchema.safeParse({}).success).toBe(false);
    expect(await prisma.mailMessage.count({ where: { status: "UNASSIGNED" } })).toBe(1);
    expect(await prisma.attachment.count()).toBe(0);

    // Zuordnung per Ticketnummer über die HTTP-Schicht.
    const res = await request(assignRoute, f.agent, { method: "POST", params: { id: row.id }, body: { ticketId: String(t.number) } });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ ticketId: t.id, ticketNumber: t.number, createdTicket: false, alreadyAssigned: false });
    const { comments } = await getTimeline(f.agentCtx, t.id);
    expect(comments).toHaveLength(2);
    // Absender ist kein Ansprechpartner des Kunden: Verfasser bleibt die E-Mail-Adresse, CC wird nicht übernommen.
    expect(comments[1]).toMatchObject({ authorType: "CONTACT", authorName: "privat.anna@gmail.com" });
    expect(comments[1]!.attachments).toHaveLength(2);
    expect((await getTicket(f.agentCtx, t.id)).ccEmails).toEqual([]);
    expect(await prisma.contact.count({ where: { email: "privat.anna@gmail.com" } })).toBe(0);
  });

  it("legt das Ticket auch an, wenn die E-Mail im Postfach nicht mehr existiert – mit Hinweis auf die fehlenden Anhänge", async () => {
    const { delivered, row } = await unassignedMail();
    fake.remove(delivered.id);
    const result = await assignMailMessage(f.adminCtx, row.id, assign({ organizationId: f.orgA.id }));
    const { comments } = await getTimeline(f.adminCtx, result.ticketId);
    expect(comments[0]!.bodyHtml).toContain("Guten Tag, anbei unser Logo");
    expect(comments[0]!.bodyHtml).toContain("Die E-Mail ist im Postfach nicht mehr vorhanden; ihre Anhänge konnten nicht geladen werden.");
    expect(comments[0]!.attachments).toEqual([]);
    expect((await getTicket(f.adminCtx, result.ticketId)).contact).toBeNull();
  });

  it("meldet eine Störung von Graph bei der Zuordnung, statt ein Ticket ohne Anhänge anzulegen", async () => {
    const { delivered, row } = await unassignedMail();
    fake.failNext({ method: "GET", path: new RegExp(`/messages/${delivered.id}$`), status: 503, times: 50 });
    await expect(assignMailMessage(f.adminCtx, row.id, assign({ organizationId: f.orgA.id }))).rejects.toBeInstanceOf(MailServiceError);
    expect(await prisma.ticket.count()).toBe(0);
    expect((await prisma.mailMessage.findUniqueOrThrow({ where: { id: row.id } })).status).toBe("UNASSIGNED");
  }, 60_000);

  it("sortiert E-Mails aus und verarbeitet aussortierte oder fehlgeschlagene erneut", async () => {
    const { row } = await unassignedMail({ from: "werbung@spam.example", subject: "Sonderangebot", html: "<p>Jetzt kaufen</p>", attachments: [] });
    const ignored = await ignoreMailMessage(f.agentCtx, row.id, { reason: "Werbung" });
    expect(ignored.status).toBe("IGNORED");
    expect((await prisma.mailMessage.findUniqueOrThrow({ where: { id: row.id } })).statusReason).toBe("Von Ben Agent aussortiert: Werbung");
    await expect(ignoreMailMessage(f.agentCtx, row.id, {})).resolves.toMatchObject({ status: "IGNORED" }); // wiederholbar
    await expect(assignMailMessage(f.agentCtx, row.id, assign({ organizationId: f.orgA.id }))).rejects.toBeInstanceOf(ConflictError);
    expect(await prisma.notification.count({ where: { mailMessageId: row.id, readAt: null } })).toBe(0);
    expect((await listTriageMessages(f.agentCtx, { status: "IGNORED", limit: 50 })).items.map((m) => m.id)).toEqual([row.id]);

    // Erneut verarbeiten: zurück in die Zuordnung (Absender weiterhin unbekannt).
    expect(await reprocessMailMessage(f.agentCtx, row.id)).toMatchObject({ status: "UNASSIGNED", outcome: "unassigned" });

    // Automatisch aussortierte Nachricht eines Kunden (z. B. aus dessen Ticketsystem): auf Wunsch doch verarbeiten.
    const auto = fake.deliver({ from: "anna@alpha.example", subject: "Meldung aus unserem System", html: "<p>Bitte prüfen</p>", headers: { Precedence: "bulk" } });
    await sync();
    const autoRow = await prisma.mailMessage.findFirstOrThrow({ where: { graphId: auto.id } });
    expect(autoRow.status).toBe("IGNORED");
    const reprocessed = await reprocessMailMessage(f.adminCtx, autoRow.id);
    expect(reprocessed).toMatchObject({ status: "PROCESSED", outcome: "ticket" });
    expect((await getTicket(f.adminCtx, reprocessed.ticketId!)).subject).toBe("Meldung aus unserem System");
    await expect(reprocessMailMessage(f.adminCtx, autoRow.id)).rejects.toBeInstanceOf(NotFoundError); // gehört jetzt zu einem Ticket

    // Fehlgeschlagene Nachricht: nach Behebung der Ursache von Hand anstoßen.
    const bad = fake.deliver({ from: "bernd@beta.example", subject: "Zuerst kaputt", html: "<p>x</p>" });
    fake.failNext({ method: "GET", path: new RegExp(`/messages/${bad.id}$`), status: 400, code: "ErrorCorruptData", times: 1 });
    await syncMailbox();
    const badRow = await prisma.mailMessage.findFirstOrThrow({ where: { graphId: bad.id } });
    expect(badRow.status).toBe("FAILED");
    expect(await reprocessMailMessage(f.adminCtx, badRow.id)).toMatchObject({ status: "PROCESSED", outcome: "ticket" });
    expect(await prisma.auditLog.count({ where: { action: "mail.reprocess" } })).toBe(3);
  });
});

describe("Sichtbarkeit von E-Mails eines Tickets", () => {
  it("richtet sich nach dem Kunden des Tickets", async () => {
    const a = fake.deliver({ from: "anna@alpha.example", subject: "Alpha-Thema", html: "<p>Alpha vertraulich</p>" });
    const b = fake.deliver({ from: "bernd@beta.example", subject: "Beta-Thema", html: "<p>Beta vertraulich</p>" });
    await sync();
    const rowA = await prisma.mailMessage.findFirstOrThrow({ where: { graphId: a.id } });
    const rowB = await prisma.mailMessage.findFirstOrThrow({ where: { graphId: b.id } });
    await expect(getMailMessage(f.restrictedCtx, rowA.id)).resolves.toMatchObject({ subject: "Alpha-Thema", ticket: { organization: { id: f.orgA.id } }, suggestions: null });
    await expect(getMailMessage(f.restrictedCtx, rowB.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getTicketMailInfo(f.restrictedCtx, rowB.ticketId!)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getTimeline(f.restrictedCtx, rowB.ticketId!)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getMailMessage(f.adminCtx, "gibt-es-nicht")).rejects.toBeInstanceOf(NotFoundError);

    // Zähler im eigenen Kundenumfang.
    await addComment(f.adminCtx, rowA.ticketId!, publicReply("an Alpha", { to: ["anna@alpha.example"] }));
    await addComment(f.adminCtx, rowB.ticketId!, publicReply("an Beta", { to: ["bernd@beta.example"] }));
    await prisma.mailMessage.updateMany({ where: { direction: "OUTBOUND", ticketId: rowB.ticketId }, data: { status: "FAILED" } });
    expect((await getMailStatus(f.adminCtx)).counts).toEqual({ unassigned: 0, failedInbound: 0, failedOutbound: 1, queuedOutbound: 1 });
    expect((await getMailStatus(f.restrictedCtx)).counts).toEqual({ unassigned: 0, failedInbound: 0, failedOutbound: 0, queuedOutbound: 1 });
    // Übersicht ausgehender E-Mails – ebenfalls nur im eigenen Kundenumfang.
    expect((await listOutboundMessages(f.adminCtx, { status: "FAILED", limit: 50 })).items).toMatchObject([{ status: "FAILED", to: [{ address: "bernd@beta.example" }], ticket: { id: rowB.ticketId, organization: { id: f.orgB.id } } }]);
    expect((await listOutboundMessages(f.restrictedCtx, { status: "FAILED", limit: 50 })).items).toEqual([]);
    expect((await listOutboundMessages(f.restrictedCtx, { status: "QUEUED", limit: 50 })).items).toMatchObject([{ ticket: { id: rowA.ticketId } }]);
    expect((await request(outboxRoute, f.restricted, { url: "http://localhost:3000/api/v1/mail/outbox" })).json).toEqual({ items: [], nextCursor: null });
  });
});

describe("Berechtigungen: jede E-Mail-Route über die HTTP-Schicht", () => {
  it("verlangt eine Anmeldung, achtet den Kundenumfang und behält Verwaltung und Zuordnung den Berechtigten vor", async () => {
    // Ausgangslage: je eine E-Mail mit Ticket für Kunde A und B, eine nicht zugeordnete, je eine fehlgeschlagene Antwort.
    const a = fake.deliver({ from: "anna@alpha.example", subject: "Alpha-Thema", html: "<p>Alpha vertraulich</p>" });
    const b = fake.deliver({ from: "bernd@beta.example", subject: "Beta-Thema", html: "<p>Beta vertraulich</p>" });
    const u = fake.deliver({ from: "jemand@unbekannt.example", subject: "Unbekannt", html: "<p>Wer bin ich?</p>" });
    await sync();
    const [rowA, rowB, rowU] = await Promise.all([a, b, u].map((m) => prisma.mailMessage.findFirstOrThrow({ where: { graphId: m.id } })));
    const outA = await addComment(f.adminCtx, rowA!.ticketId!, publicReply("an Alpha", { to: ["anna@alpha.example"] }));
    const outB = await addComment(f.adminCtx, rowB!.ticketId!, publicReply("an Beta", { to: ["bernd@beta.example"] }));
    await prisma.mailMessage.updateMany({ where: { direction: "OUTBOUND" }, data: { status: "FAILED", nextAttemptAt: null } });
    const template = await createReplyTemplate(f.adminCtx, replyTemplateSchema.parse({ name: "Gruß", bodyHtml: "<p>Guten Tag</p>" }));
    const id = (value: string) => ({ params: { id: value } });
    const post = (value: string, body?: unknown) => ({ method: "POST", ...id(value), ...(body !== undefined ? { body } : {}) });

    // Aufruf je Route: [Bezeichnung, Aufruf, erwarteter Status ohne Anmeldung / eingeschränkt (Kunde A) / Agent / Administrator]
    type Who = { id: string } | null;
    const routes: [string, (who: Who) => Promise<{ status: number }>, [number, number, number, number]][] = [
      ["GET /mail/status", (w) => request(statusRoute, w), [401, 200, 200, 200]],
      ["GET /mail/inbox", (w) => request(inboxRoute, w, { url: "http://localhost:3000/api/v1/mail/inbox" }), [401, 403, 200, 200]],
      ["GET /mail/outbox", (w) => request(outboxRoute, w, { url: "http://localhost:3000/api/v1/mail/outbox" }), [401, 200, 200, 200]],
      ["GET /mail/messages/:id (Kunde A)", (w) => request(messageRoute, w, id(rowA!.id)), [401, 200, 200, 200]],
      ["GET /mail/messages/:id (Kunde B)", (w) => request(messageRoute, w, id(rowB!.id)), [401, 404, 200, 200]],
      ["GET /mail/messages/:id (ohne Kunde)", (w) => request(messageRoute, w, id(rowU!.id)), [401, 404, 200, 200]],
      ["GET /mail/messages/:id (ausgehend, Kunde B)", (w) => request(messageRoute, w, id(outB.mailMessageId!)), [401, 404, 200, 200]],
      ["GET /tickets/:id/mail (Kunde B)", (w) => request(ticketMailRoute, w, id(rowB!.ticketId!)), [401, 404, 200, 200]],
      ["GET /tickets/:id/timeline (Kunde B)", (w) => request(timelineRoute, w, id(rowB!.ticketId!)), [401, 404, 200, 200]],
      ["POST /tickets/:id/comments mit E-Mail (Kunde B)", (w) => request(commentsRoute, w, post(rowB!.ticketId!, { kind: "PUBLIC_REPLY", bodyHtml: "<p>x</p>", email: { send: true, to: ["bernd@beta.example"] } })), [401, 404, 201, 201]],
      ["PATCH /tickets/:id ccEmails (Kunde B)", (w) => request(ticketRoute, w, { method: "PATCH", ...id(rowB!.ticketId!), body: { ccEmails: ["mitleser@boese.example"] } }), [401, 404, 200, 200]],
      ["POST /mail/messages/:id/retry (Kunde B)", (w) => request(retryRoute, w, post(outB.mailMessageId!)), [401, 404, 200, 409]],
      ["POST /mail/messages/:id/retry (Kunde A)", (w) => request(retryRoute, w, post(outA.mailMessageId!)), [401, 200, 409, 409]],
      ["POST /mail/messages/:id/ignore", (w) => request(ignoreRoute, w, post(rowU!.id, {})), [401, 403, 200, 200]],
      ["POST /mail/messages/:id/reprocess", (w) => request(reprocessRoute, w, post(rowU!.id)), [401, 403, 200, 409]],
      ["POST /mail/messages/:id/assign", (w) => request(assignRoute, w, post(rowU!.id, { organizationId: f.orgA.id })), [401, 403, 200, 200]],
      ["POST /mail/test", (w) => request(testRoute, w, { method: "POST" }), [401, 403, 403, 200]],
      ["GET /admin/mail/settings", (w) => request(settingsRoute, w), [401, 403, 403, 200]],
      ["PATCH /admin/mail/settings", (w) => request(settingsPatchRoute, w, { method: "PATCH", body: { displayName: "Support" } }), [401, 403, 403, 200]],
      ["GET /reply-templates", (w) => request(templatesRoute, w), [401, 200, 200, 200]],
      ["GET /admin/reply-templates", (w) => request(adminTemplatesRoute, w), [401, 403, 403, 200]],
      ["POST /admin/reply-templates", (w) => request(adminTemplateCreateRoute, w, { method: "POST", body: { name: "Neu", bodyHtml: "<p>x</p>" } }), [401, 403, 403, 201]],
      ["PATCH /admin/reply-templates/:id", (w) => request(adminTemplatePatchRoute, w, { method: "PATCH", ...id(template.id), body: { sortOrder: 3 } }), [401, 403, 403, 200]],
      ["DELETE /admin/reply-templates/:id", (w) => request(adminTemplateDeleteRoute, w, { method: "DELETE", ...id(template.id) }), [401, 403, 403, 204]],
    ];
    const who: Who[] = [null, f.restricted, f.agent, f.admin];
    const actual: Record<string, number[]> = {};
    const expected: Record<string, number[]> = {};
    for (const [name, call, statuses] of routes) {
      expected[name] = statuses;
      actual[name] = [];
      for (const w of who) actual[name].push((await call(w)).status);
    }
    expect(actual).toEqual(expected);

    // Was der eingeschränkte Benutzer sehen durfte, enthält nichts von Kunde B und nichts Unzugeordnetes.
    const status = (await request(statusRoute, f.restricted)).json as { canTriage: boolean; counts: Record<string, number> };
    expect(status).toMatchObject({ canTriage: false, counts: { unassigned: 0, failedInbound: 0 } });
    const outbox = (await request(outboxRoute, f.restricted, { url: "http://localhost:3000/api/v1/mail/outbox?status=SENT" })).json as { items: unknown[] };
    expect(JSON.stringify(outbox)).not.toMatch(/beta|Beta/);
    const sentOrQueued = (await request(outboxRoute, f.restricted, { url: "http://localhost:3000/api/v1/mail/outbox?status=QUEUED" })).json;
    expect(JSON.stringify(sentOrQueued)).not.toMatch(/beta|Beta/);
    expect((await listNotifications(f.restrictedCtx)).items.every((n) => n.type !== "MAIL_UNASSIGNED" && !/Beta|bernd/i.test(`${n.title} ${n.body}`))).toBe(true);
    // Der abgelehnte Versuch des eingeschränkten Benutzers hat an Kunde B nichts verändert.
    expect(await prisma.auditLog.count({ where: { actorUserId: f.restricted.id, organizationId: f.orgB.id } })).toBe(0);
  }, 60_000);

  it("eingeschränkte Benutzer können keine Absenderadresse eines anderen Kunden als Ansprechpartner hinterlegen", async () => {
    // Die Adresse eines Ansprechpartners bestimmt, wohin künftige E-Mails dieses Absenders einsortiert werden.
    await prisma.organization.update({ where: { id: f.orgB.id }, data: { domains: ["beta.example"] } });
    const own = await createContact(f.restrictedCtx, f.orgA.id, { lastName: "Neu", email: "neu@alpha.example" });
    // (1) Adresse ist bereits Ansprechpartner von Kunde B, (2) Domain gehört zu Kunde B.
    await expect(createContact(f.restrictedCtx, f.orgA.id, { lastName: "Umleitung", email: "bernd@beta.example" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(createContact(f.restrictedCtx, f.orgA.id, { lastName: "Umleitung", email: "Chef@Beta.example" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateContact(f.restrictedCtx, own.id, { email: "chef@beta.example" })).rejects.toThrow(/bereits einem anderen Kunden zugeordnet/);
    // Unverfängliche Änderungen bleiben möglich – auch am bestehenden Ansprechpartner ohne Adresswechsel.
    await expect(updateContact(f.restrictedCtx, own.id, { email: "neu2@alpha.example", position: "Einkauf" })).resolves.toMatchObject({ id: own.id });
    await expect(updateContact(f.restrictedCtx, own.id, { email: "NEU2@alpha.example", phone: "030 1234" })).resolves.toMatchObject({ id: own.id });
    await expect(createContact(f.restrictedCtx, f.orgA.id, { lastName: "Extern", email: "berater@agentur.example" })).resolves.toMatchObject({ id: expect.any(String) });
    // Benutzer mit vollem Kundenumfang entscheiden das selbst (z. B. externer Berater mit Adresse einer Kundendomain).
    await expect(createContact(f.agentCtx, f.orgA.id, { lastName: "Berater", email: "chef@beta.example" })).resolves.toMatchObject({ id: expect.any(String) });

    // Die E-Mail des fremden Absenders landet deshalb nie beim eingeschränkten Benutzer: Kunde B bzw. – wo ein
    // Benutzer mit vollem Umfang die Adresse bewusst doppelt vergeben hat – die manuelle Zuordnung.
    fake.deliver({ from: "bernd@beta.example", subject: "Vertraulich", html: "<p>Nur für Beta</p>" });
    expect(await sync()).toMatchObject({ tickets: 1 });
    expect((await prisma.ticket.findFirstOrThrow({ where: { subject: "Vertraulich" } })).organizationId).toBe(f.orgB.id);
    expect(await notificationsOf(f.restricted.id)).toHaveLength(0);
  });
});

describe("Antwort-Editor: Empfänger, CC, Signatur, Betreff", () => {
  it("liefert Vorschläge aus Ansprechpartnern und E-Mail-Verlauf", async () => {
    await prisma.mailbox.updateMany({ data: { signatureHtml: "<p>Viele Grüße<br>{{agent.name}} · {{agent.email}}</p>" } });
    await prisma.contact.create({ data: { organizationId: f.orgA.id, firstName: "Kurt", lastName: "Kollege", email: "kurt@alpha.example" } });
    await prisma.contact.create({ data: { organizationId: f.orgA.id, lastName: "Inaktiv", email: "weg@alpha.example", isActive: false } });
    const mail = fake.deliver({ from: "anna@alpha.example", to: [fake.mailbox, "extern@partner.example"], cc: ["chef@alpha.example"], subject: "WG: Angebot", html: "<p>x</p>" });
    await sync();
    const ticketId = (await prisma.mailMessage.findFirstOrThrow({ where: { graphId: mail.id } })).ticketId!;
    const ticket = await getTicket(f.agentCtx, ticketId);

    const info = await getTicketMailInfo(f.agentCtx, String(ticket.number));
    expect(info).toMatchObject({
      enabled: true,
      mailbox: fake.mailbox,
      defaultTo: [{ address: "anna@alpha.example", name: "Anna Albrecht" }],
      ccEmails: ["extern@partner.example", "chef@alpha.example"],
      subjectPreview: `AW: Angebot [SD-${ticket.number}]`,
      signaturePreviewHtml: "<p>Viele Grüße<br />Ben Agent · agent@test.local</p>",
      limits: { to: 10, cc: 20, attachmentsMb: 20 },
    });
    expect(info.suggestions).toEqual([
      { address: "anna@alpha.example", name: "Anna Albrecht" },
      { address: "kurt@alpha.example", name: "Kurt Kollege" },
      { address: "extern@partner.example", name: null },
      { address: "chef@alpha.example", name: null },
    ]);

    // CC-Empfänger am Ticket pflegen (PATCH /tickets/:id) – protokolliert wie jede Ticketänderung.
    const patched = await request(ticketRoute, f.agent, { method: "PATCH", params: { id: ticketId }, body: { ccEmails: ["Chef@Alpha.example", "chef@alpha.example", "neu@alpha.example"] } });
    expect(patched).toMatchObject({ status: 200, json: { changed: ["ccEmails"] } });
    expect((await getTicket(f.agentCtx, ticketId)).ccEmails).toEqual(["chef@alpha.example", "neu@alpha.example"]);
    expect((await request(ticketRoute, f.agent, { method: "PATCH", params: { id: ticketId }, body: { ccEmails: ["kein-at"] } })).status).toBe(400);
    const viaApi = await request(ticketMailRoute, f.restricted, { params: { id: ticketId } });
    expect(viaApi.json).toMatchObject({ enabled: true, ccEmails: ["chef@alpha.example", "neu@alpha.example"] });

    // Antwort über die HTTP-Schicht: E-Mail wird vorgemerkt; interne Notiz mit Versandwunsch wird abgelehnt.
    const reply = await request(commentsRoute, f.agent, { method: "POST", params: { id: ticketId }, body: { kind: "PUBLIC_REPLY", bodyHtml: "<p>Antwort</p>", email: { send: true, to: ["anna@alpha.example"], cc: ["neu@alpha.example"] } } });
    expect(reply.status).toBe(201);
    expect(reply.json!.mailMessageId).toEqual(expect.any(String));
    const note = await request(commentsRoute, f.agent, { method: "POST", params: { id: ticketId }, body: { kind: "INTERNAL_NOTE", bodyHtml: "<p>intern</p>", email: { send: true, to: ["anna@alpha.example"] } } });
    expect(note).toMatchObject({ status: 400, json: { error: { code: "validation", message: "Interne Notizen können nicht per E-Mail versendet werden." } } });
    expect((await sendQueuedMail()).counts.sent).toBe(1);
    expect(fake.sent[0]).toMatchObject({ to: ["anna@alpha.example"], cc: ["neu@alpha.example"] });

    // Ohne E-Mail-Anbindung: Editor erfährt es, die übrigen Angaben bleiben nutzbar.
    disableMail();
    expect(await getTicketMailInfo(f.agentCtx, ticketId)).toMatchObject({ enabled: false, mailbox: null, signaturePreviewHtml: "" });
    const refused = await request(commentsRoute, f.agent, { method: "POST", params: { id: ticketId }, body: { kind: "PUBLIC_REPLY", bodyHtml: "<p>x</p>", email: { send: true, to: ["anna@alpha.example"] } } });
    expect(refused).toMatchObject({ status: 409, json: { error: { code: "mail_disabled" } } });
    expect((await request(statusRoute, f.agent)).json).toMatchObject({ enabled: false, mailbox: null });
  });
});

describe("Verwaltung: Postfach, Verbindungstest, Antwortvorlagen", () => {
  it("zeigt den Zustand der Anbindung allen Benutzern und die Einstellungen nur Administratoren", async () => {
    const status = await getMailStatus(f.restrictedCtx);
    expect(status).toMatchObject({ enabled: true, canTriage: false, mailbox: { address: fake.mailbox, lastSyncAt: null, lastSyncError: null } });
    expect(status.mailbox!.syncFromAt).toBeInstanceOf(Date);
    await sync();
    expect((await getMailStatus(f.agentCtx)).mailbox!.lastSyncAt).toBeInstanceOf(Date);

    await expect(getMailSettings(f.agentCtx)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateMailSettings(f.agentCtx, { displayName: "x" })).rejects.toBeInstanceOf(ForbiddenError);
    const updated = await updateMailSettings(f.adminCtx, {
      displayName: "xperteer Support",
      signatureHtml: '<p onclick="x()">Mit freundlichen Grüßen<br>{{agent.name}}</p><script>alert(1)</script><img src="https://tracker.example/logo.png"><p><a href="mailto:{{agent.email}}">{{agent.email}}</a></p>',
    });
    expect(updated.displayName).toBe("xperteer Support");
    expect(updated.signatureHtml).toBe('<p>Mit freundlichen Grüßen<br />{{agent.name}}</p><p><a href="mailto:{{agent.email}}" rel="noopener noreferrer nofollow" target="_blank">{{agent.email}}</a></p>');
    expect(updated.signaturePreviewHtml).toContain("Ada Admin");
    expect(updated.signaturePreviewHtml).toContain("mailto:admin@test.local");
    expect(updated.placeholders).toEqual(["{{agent.name}}", "{{agent.title}}", "{{agent.contact}}", "{{agent.phone}}", "{{agent.mobile}}", "{{agent.email}}", "{{logo}}"]);
    expect((await updateMailSettings(f.adminCtx, { signatureHtml: "<p> </p>" })).signatureHtml).toBeNull();
    expect((await getMailSettings(f.adminCtx)).displayName).toBe("xperteer Support");
    expect(await prisma.auditLog.count({ where: { action: "mail.settings_update", actorUserId: f.admin.id } })).toBe(2);

    disableMail();
    await expect(updateMailSettings(f.adminCtx, { displayName: "y" })).rejects.toBeInstanceOf(MailDisabledError);
    expect(await getMailSettings(f.adminCtx)).toMatchObject({ enabled: false, address: null });
  });

  it("pausiert die Anbindung auf Wunsch eines Administrators: kein Abruf, kein Versand – vorgemerkte E-Mails bleiben liegen", async () => {
    const { id } = await createTicket(f.agentCtx, ticketInput(f));
    await addComment(f.agentCtx, id, publicReply("vor der Pause geschrieben", { to: ["anna@alpha.example"] }));
    const failed = await addComment(f.agentCtx, id, publicReply("früher fehlgeschlagen", { to: ["anna@alpha.example"] }));
    await prisma.mailMessage.update({ where: { id: failed.mailMessageId! }, data: { status: "FAILED", nextAttemptAt: null } });
    fake.deliver({ from: "anna@alpha.example", subject: "Während der Pause eingegangen", html: "<p>x</p>" });

    await expect(updateMailSettings(f.agentCtx, { isActive: false })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await updateMailSettings(f.adminCtx, { isActive: false })).toMatchObject({ enabled: true, isActive: false });
    fake.resetLog();
    const tokens = fake.tokenRequests;
    expect((await syncMailbox()).state).toBe("inactive");
    expect((await sendQueuedMail()).state).toBe("inactive");
    expect(fake.requests).toHaveLength(0);
    expect(fake.tokenRequests).toBe(tokens);
    expect(fake.sent).toHaveLength(0);

    // Die Oberfläche erfährt es; Antworten ohne E-Mail bleiben möglich, mit E-Mail werden sie klar abgelehnt.
    expect(await getMailStatus(f.agentCtx)).toMatchObject({ enabled: true, mailbox: { isActive: false }, counts: { queuedOutbound: 1, failedOutbound: 1 } });
    expect((await getTicketMailInfo(f.agentCtx, id)).enabled).toBe(false);
    await expect(addComment(f.agentCtx, id, publicReply("während der Pause", { to: ["anna@alpha.example"] }))).rejects.toThrow(/E-Mail-Anbindung ist pausiert/);
    await expect(retryOutboundMail(f.agentCtx, failed.mailMessageId!)).rejects.toBeInstanceOf(MailDisabledError);
    await expect(addComment(f.agentCtx, id, publicReply("ohne E-Mail"))).resolves.toMatchObject({ mailMessageId: null });
    expect(await prisma.mailMessage.count({ where: { direction: "OUTBOUND" } })).toBe(2);

    // Wieder eingeschaltet: Liegengebliebenes wird nachgeholt.
    expect((await updateMailSettings(f.adminCtx, { isActive: true })).isActive).toBe(true);
    expect((await getTicketMailInfo(f.agentCtx, id)).enabled).toBe(true);
    expect((await sendQueuedMail()).counts).toMatchObject({ sent: 1 });
    expect((await syncMailbox()).counts).toMatchObject({ tickets: 1 });
    expect((await prisma.auditLog.findMany({ where: { action: "mail.settings_update" }, orderBy: { at: "asc" } })).map((a) => a.metadata)).toEqual([{ isActive: false }, { isActive: true }]);
  });

  it("prüft die Verbindung Schritt für Schritt mit echten Aufrufen – ohne etwas zu senden", async () => {
    await expect(testMailConnection(f.agentCtx)).rejects.toBeInstanceOf(ForbiddenError);
    fake.deliver({ from: "anna@alpha.example", subject: "x", html: "<p>x</p>" });
    const ok = await testMailConnection(f.adminCtx);
    expect(ok.ok).toBe(true);
    expect(ok.steps.map((s) => [s.step, s.ok])).toEqual([["Konfiguration", true], ["Anmeldung", true], ["Postfach", true], ["Lesen", true], ["Schreiben", true], ["Senden", true]]);
    expect(ok.steps[2]!.message).toContain("1 Nachrichten, davon 1 ungelesen");
    expect(fake.sent).toHaveLength(0);
    expect(fake.drafts()).toHaveLength(0); // Testentwurf wurde wieder gelöscht
    expect(fake.messages.size).toBe(1);

    // Berechtigung nur in Exchange vergeben (RBAC für Anwendungen): Mail.Send steht nicht im Token → „nicht prüfbar“.
    fake.tokenRoles = [];
    const unknown = await testMailConnection(f.adminCtx);
    expect(unknown.ok).toBe(true);
    expect(unknown.steps.at(-1)).toMatchObject({ step: "Senden", ok: null });
    expect(unknown.steps.at(-1)!.message).toMatch(/Nicht prüfbar/);

    fake.forbidden = true;
    const denied = await testMailConnection(f.adminCtx);
    expect(denied.ok).toBe(false);
    expect(denied.steps.at(-1)).toMatchObject({ step: "Postfach", ok: false });
    expect(denied.steps.at(-1)!.message).toMatch(/keinen Zugriff auf das Postfach/);
    fake.forbidden = false;

    fake.clientSecret = "inzwischen-geändert";
    const badSecret = await testMailConnection(f.adminCtx);
    expect(badSecret.steps.at(-1)).toMatchObject({ step: "Anmeldung", ok: false });
    expect(badSecret.steps.at(-1)!.message).toMatch(/invalid_client.*Clientschlüssel ist falsch oder abgelaufen/);
    // Weder das Geheimnis noch ein Token erscheinen in Meldungen oder im Protokoll.
    expect(JSON.stringify([ok, unknown, denied, badSecret])).not.toMatch(/fake-secret|eyJ/);

    disableMail();
    expect(await testMailConnection(f.adminCtx)).toMatchObject({ ok: false, steps: [{ step: "Konfiguration", ok: false }] });
    expect(await prisma.auditLog.count({ where: { action: "mail.test" } })).toBe(5);
  });

  it("verwaltet Antwortvorlagen als Stammdaten", async () => {
    await expect(createReplyTemplate(f.agentCtx, replyTemplateSchema.parse({ name: "Gruß", bodyHtml: "<p>x</p>" }))).rejects.toBeInstanceOf(ForbiddenError);
    const greeting = await createReplyTemplate(f.adminCtx, replyTemplateSchema.parse({ name: "Eingangsbestätigung", bodyHtml: '<p>Vielen Dank für Ihre Anfrage.</p><script>alert(1)</script><img src="https://x.example/y.png">', sortOrder: 2 }));
    const closing = await createReplyTemplate(f.adminCtx, replyTemplateSchema.parse({ name: "Abschluss", bodyHtml: "<p>Wir schließen das Ticket.</p>", sortOrder: 1 }));
    await expect(createReplyTemplate(f.adminCtx, replyTemplateSchema.parse({ name: "Leer", bodyHtml: "<p> </p>" }))).rejects.toBeInstanceOf(ValidationError);
    await expect(createReplyTemplate(f.adminCtx, replyTemplateSchema.parse({ name: "Abschluss", bodyHtml: "<p>doppelt</p>" }))).rejects.toMatchObject({ code: "P2002" });

    // Alle Benutzer sehen die aktiven Vorlagen (bereinigt, sortiert).
    expect(await listActiveReplyTemplates(f.restrictedCtx)).toEqual([
      { id: closing.id, name: "Abschluss", bodyHtml: "<p>Wir schließen das Ticket.</p>", bodyHtmlEn: null },
      { id: greeting.id, name: "Eingangsbestätigung", bodyHtml: "<p>Vielen Dank für Ihre Anfrage.</p>", bodyHtmlEn: null },
    ]);
    // Englische Fassung: optional, bereinigt; leer heißt „keine“.
    await updateReplyTemplate(f.adminCtx, greeting.id, { bodyHtmlEn: "<p>Thank you for your request.</p><script>x</script>" });
    expect((await listActiveReplyTemplates(f.agentCtx)).find((t) => t.id === greeting.id)!.bodyHtmlEn).toBe("<p>Thank you for your request.</p>");
    await updateReplyTemplate(f.adminCtx, greeting.id, { bodyHtmlEn: "<p> </p>" });
    expect((await listActiveReplyTemplates(f.agentCtx)).find((t) => t.id === greeting.id)!.bodyHtmlEn).toBeNull();
    await updateReplyTemplate(f.adminCtx, closing.id, { isActive: false, bodyHtml: '<p onclick="x()">Neu</p>' });
    expect((await listActiveReplyTemplates(f.agentCtx)).map((t) => t.name)).toEqual(["Eingangsbestätigung"]);
    await expect(listReplyTemplates(f.agentCtx)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await listReplyTemplates(f.adminCtx)).map((t) => [t.name, t.isActive, t.bodyHtml])).toEqual([["Abschluss", false, "<p>Neu</p>"], ["Eingangsbestätigung", true, "<p>Vielen Dank für Ihre Anfrage.</p>"]]);
    await deleteReplyTemplate(f.adminCtx, greeting.id);
    await expect(deleteReplyTemplate(f.adminCtx, greeting.id)).rejects.toBeInstanceOf(NotFoundError);
    expect((await prisma.auditLog.findMany({ where: { entityType: "reply_template" }, orderBy: { at: "asc" } })).map((a) => a.action)).toEqual(["reply_template.create", "reply_template.create", "reply_template.update", "reply_template.update", "reply_template.update", "reply_template.delete"]);
  });

  it("lässt die Health-Probe und die übrige Anwendung von Störungen der E-Mail-Anbindung unberührt", async () => {
    // Graph verweigert den Zugriff und die Anmeldung scheitert: Synchronisation und Versand melden den Fehler am Postfach …
    const { id } = await createTicket(f.agentCtx, ticketInput(f));
    await addComment(f.agentCtx, id, publicReply("wird später gesendet", { to: ["anna@alpha.example"] }));
    fake.forbidden = true;
    fake.clientSecret = "inzwischen-abgelaufen"; // der Anwendung ist weiterhin nur der alte Schlüssel bekannt
    expect((await syncMailbox()).state).toBe("error");
    expect((await sendQueuedMail()).state).toBe("ok");
    const mailbox = await prisma.mailbox.findFirstOrThrow();
    expect(mailbox.lastSyncError).toMatch(/Anmeldung der App-Registrierung bei Microsoft ist fehlgeschlagen \(invalid_client\)/);
    expect(mailbox.lastSyncError).not.toMatch(/fake-secret|inzwischen-abgelaufen|eyJ/);
    // … die Health-Probe bleibt grün, Tickets lassen sich weiter bearbeiten, die vorgemerkte E-Mail wartet auf den nächsten Versuch.
    const health = await healthRoute();
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: "ok" });
    await expect(addComment(f.agentCtx, id, publicReply("ohne E-Mail"))).resolves.toMatchObject({ mailMessageId: null });
    expect((await request(statusRoute, f.agent)).json).toMatchObject({ enabled: true, counts: { queuedOutbound: 1 } });
    const queued = await prisma.mailMessage.findFirstOrThrow({ where: { direction: "OUTBOUND" } });
    expect(queued).toMatchObject({ status: "QUEUED", attempts: 1 });
    expect(queued.lastError).not.toMatch(/fake-secret|inzwischen-abgelaufen|eyJ/);
  });

  it("plant die E-Mail-Jobs ein", () => {
    expect(JOBS["mail.sync"].everyMs).toBe(60_000);
    expect(JOBS["mail.send"].everyMs).toBe(60_000);
    pointAppAtFakeGraph(fake, { MAIL_SYNC_INTERVAL_SECONDS: "120" });
    expect(JOBS["mail.sync"].everyMs).toBe(120_000);
  });
});
