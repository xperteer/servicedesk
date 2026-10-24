import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as portalTicketRoute } from "@/app/api/portal/tickets/[number]/route";
import { PATCH as contactPatchRoute } from "@/app/api/v1/contacts/[id]/route";
import { GET as mailInfoRoute } from "@/app/api/v1/tickets/[id]/mail/route";
import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { PORTAL_LANG_COOKIE } from "@/lib/i18n/portal";
import { PORTAL_SESSION_COOKIE } from "@/lib/portal-host";
import { processTimeRules } from "@/modules/automation/engine";
import { ruleSchema, type RuleInput } from "@/modules/automation/schemas";
import { createRule } from "@/modules/automation/service";
import { DEFAULT_ACKNOWLEDGEMENT_HTML, DEFAULT_ACKNOWLEDGEMENT_HTML_EN } from "@/modules/mail/acknowledgement";
import { getMailSettings, updateMailSettings } from "@/modules/mail/admin";
import { syncMailbox } from "@/modules/mail/inbound";
import { sendQueuedMail, setOutboundSleep } from "@/modules/mail/outbound";
import { createPortalSession, resolvePortalSession } from "@/modules/portal/session";
import { getSurveySettings, updateSurveySettings } from "@/modules/survey/service";
import { DEFAULT_SURVEY_HTML_EN } from "@/modules/survey/template";
import { addComment, createTicket, updateTicket } from "@/modules/tickets/service";
import { createCommentSchema } from "@/modules/tickets/schemas";
import { dispatchOutbox } from "@/worker/jobs";
import type { FakeGraph } from "../support/fake-graph";
import { callRoute } from "./api-helpers";
import { html, seedFixtures, type Fixtures } from "./helpers";
import { createMailbox, publicReply, startFakeGraph, stopFakeGraph, ticketInput } from "./mail-helpers";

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
  fake.messages.clear();
  fake.sent.length = 0;
  fake.clearFailures();
  fake.resetLog();
  await createMailbox(fake, { signatureHtml: "<p>Mit freundlichen Grüßen<br>{{agent.name}}</p>" });
  await updateMailSettings(f.adminCtx, { signatureHtmlEn: "<p>Kind regards<br>{{agent.name}}</p>" });
});

const drain = async () => {
  for (let i = 0; i < 5; i++) if ((await dispatchOutbox()).processed === 0) break;
  await sendQueuedMail();
};
const setContactLanguage = (contactId: string, language: "DE" | "EN" | null) => prisma.contact.update({ where: { id: contactId }, data: { language } });

describe("Sprachen: Stammdaten", () => {
  it("Sprache am Ansprechpartner und Standardsprache des Kunden – mit Audit", async () => {
    const res = await callRoute(contactPatchRoute, f.agent, { method: "PATCH", params: { id: f.contactA.id }, body: { language: "EN" } });
    expect(res.status, res.text).toBe(200);
    expect((await prisma.contact.findUniqueOrThrow({ where: { id: f.contactA.id } })).language).toBe("EN");
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "contact.update", entityId: f.contactA.id } });
    expect(log.changes).toEqual({ language: { from: null, to: "EN" } });
    expect((await callRoute(contactPatchRoute, f.agent, { method: "PATCH", params: { id: f.contactA.id }, body: { language: "FR" } })).status).toBe(400);
    await callRoute(contactPatchRoute, f.agent, { method: "PATCH", params: { id: f.contactA.id }, body: { language: null } });
    expect((await prisma.contact.findUniqueOrThrow({ where: { id: f.contactA.id } })).language).toBeNull();
  });
});

describe("Sprachen: Antworten per E-Mail", () => {
  it("Betreff-Präfix und Signatur folgen der Sprache des Empfängers; der Editor kennt beide Fassungen", async () => {
    const t = await createTicket(f.agentCtx, ticketInput(f));
    await addComment(f.agentCtx, t.id, publicReply("Erste Antwort", { to: ["anna@alpha.example"] }));
    await setContactLanguage(f.contactA.id, "EN");
    const info = await callRoute(mailInfoRoute, f.agent, { params: { id: String(t.number) } });
    expect(info.json.language).toMatchObject({ current: "EN", fallback: "EN", source: "contact", byAddress: { "anna@alpha.example": "EN" } });
    expect(info.json.subjectPreview).toBe(`RE: Lieferscheindruck verschoben [SD-${t.number}]`);
    expect(info.json.language.previews.DE.subject).toBe(`AW: Lieferscheindruck verschoben [SD-${t.number}]`);
    expect(info.json.signaturePreviewHtml).toContain("Kind regards");

    await addComment(f.agentCtx, t.id, publicReply("Second reply in English", { to: ["anna@alpha.example"] }));
    await drain();
    const [first, second] = fake.sent;
    expect(first!.subject).toBe(`Lieferscheindruck verschoben [SD-${t.number}]`);
    expect(first!.bodyHtml).toContain("Mit freundlichen Grüßen");
    expect(second!.subject).toBe(`RE: Lieferscheindruck verschoben [SD-${t.number}]`);
    expect(second!.bodyHtml).toContain("Kind regards");
    expect(second!.bodyHtml).not.toContain("Mit freundlichen Grüßen");

    // Empfänger ohne Kundenzuordnung: Sprache des Ansprechpartners des Tickets; Standardsprache des Kunden greift ohne eigene Sprache.
    await setContactLanguage(f.contactA.id, null);
    await prisma.organization.update({ where: { id: f.orgA.id }, data: { defaultLanguage: "EN" } });
    await addComment(f.agentCtx, t.id, publicReply("Third", { to: ["extern@other.example"] }));
    await drain();
    expect(fake.sent[2]!.subject).toMatch(/^RE: /);
    await prisma.organization.update({ where: { id: f.orgA.id }, data: { defaultLanguage: "DE" } });
    await addComment(f.agentCtx, t.id, publicReply("Vierte", { to: ["anna@alpha.example"] }));
    await drain();
    expect(fake.sent[3]!.subject).toMatch(/^AW: /);
  });

  it("Erkennt eine englische Kundennachricht als Hinweis, ohne die Einstellung zu ändern", async () => {
    const t = await createTicket(f.agentCtx, ticketInput(f));
    await addComment(f.agentCtx, t.id, createCommentSchema.parse({ kind: "CUSTOMER_MESSAGE", bodyHtml: html("Hello, could you please check the delivery note layout? Thank you") }));
    const info = await callRoute(mailInfoRoute, f.agent, { params: { id: String(t.number) } });
    expect(info.json.language).toMatchObject({ current: "DE", detected: "EN", contactId: f.contactA.id });
  });
});

describe("Sprachen: Eingangsbestätigung", () => {
  const deliver = (from: string, subject: string) => fake.deliver({ from: { address: from, name: "Anna Albrecht" }, to: [fake.mailbox], subject, html: "<p>Hello, the printer does not work.</p>" });

  it("englische Fassung für englischsprachige Absender, sonst die deutsche – samt Präfix und Antwortzeit", async () => {
    await prisma.slaTarget.updateMany({ where: { policyId: f.sla.id, priority: "NORMAL" }, data: { firstResponseMinutes: 240 } });
    await updateMailSettings(f.adminCtx, { acknowledgementEnabled: true, acknowledgementHtml: DEFAULT_ACKNOWLEDGEMENT_HTML });
    // Ohne englische Fassung: deutsch, auch für englischsprachige Ansprechpartner.
    await setContactLanguage(f.contactA.id, "EN");
    deliver("anna@alpha.example", "Printer");
    await syncMailbox();
    let [ack] = await prisma.mailMessage.findMany({ where: { isAcknowledgement: true }, orderBy: { createdAt: "asc" } });
    expect(ack!.subject).toMatch(/^AW: Printer \[SD-\d+\]$/);
    expect(ack!.bodyHtml).toContain("vielen Dank für Ihre Nachricht");

    // Mit englischer Fassung.
    await updateMailSettings(f.adminCtx, { acknowledgementHtmlEn: DEFAULT_ACKNOWLEDGEMENT_HTML_EN });
    const settings = await getMailSettings(f.adminCtx);
    expect(settings.acknowledgement).toMatchObject({ bodyHtmlEn: expect.stringContaining("thank you for your message"), exampleEn: { subject: "RE: Delivery note does not print [SD-1042]" } });
    await prisma.mailMessage.updateMany({ where: { isAcknowledgement: true }, data: { createdAt: new Date(Date.now() - 2 * 3_600_000) } });
    deliver("anna@alpha.example", "Second printer");
    await syncMailbox();
    ack = (await prisma.mailMessage.findMany({ where: { isAcknowledgement: true }, orderBy: { createdAt: "asc" } }))[1];
    expect(ack!.subject).toMatch(/^RE: Second printer \[SD-\d+\]$/);
    expect(ack!.bodyHtml).toContain("thank you for your message");
    expect(ack!.bodyHtml).toContain("within 4 hours (business hours: Mon–Fri");
    expect(await prisma.auditLog.findFirst({ where: { action: "mail.acknowledge" }, orderBy: { at: "desc" } })).toMatchObject({ metadata: { language: "EN" } });
  });
});

describe("Sprachen: Zufriedenheitsumfrage", () => {
  async function solvedTicket() {
    const t = await createTicket(f.agentCtx, ticketInput(f), new Date(Date.now() - 3_600_000));
    await addComment(f.agentCtx, t.id, publicReply("Bitte prüfen."), new Date(Date.now() - 1_800_000));
    await updateTicket(f.agentCtx, t.id, { status: "SOLVED" });
    await drain();
    return t;
  }

  it("englischer Betreff, Links und Hinweis für englischsprachige Ansprechpartner – nur mit englischer Fassung", async () => {
    await updateSurveySettings(f.adminCtx, { enabled: true, intervalDays: 1 });
    await setContactLanguage(f.contactA.id, "EN");
    await solvedTicket();
    let mail = fake.sent.find((m) => m.subject.includes("zufrieden") || m.subject.includes("satisfied"))!;
    expect(mail.subject).toMatch(/^Wie zufrieden waren Sie\?/);

    await updateSurveySettings(f.adminCtx, { bodyHtmlEn: DEFAULT_SURVEY_HTML_EN });
    expect((await getSurveySettings(f.adminCtx)).exampleEn.subject).toBe("How satisfied were you? – Delivery note does not print [SD-1042]");
    await prisma.satisfactionSurvey.updateMany({ data: { sentAt: new Date(Date.now() - 3 * 86_400_000) } });
    fake.sent.length = 0;
    await solvedTicket();
    mail = fake.sent.find((m) => m.subject.includes("satisfied"))!;
    expect(mail.subject).toMatch(/^How satisfied were you\? – Lieferscheindruck verschoben \[SD-\d+\]$/);
    expect(mail.bodyHtml).toContain("we have marked your request");
    expect(mail.bodyHtml).toContain("Dissatisfied");
    expect(mail.bodyHtml).toContain("This email was sent automatically");
    expect(mail.bodyHtml).toContain("Kind regards");
  });
});

describe("Sprachen: Erinnerung einer Regel", () => {
  const newRule = (ctx: Ctx, input: RuleInput) => createRule(ctx, ruleSchema.parse({ isActive: true, ...input }));

  it("verwendet die englische Fassung der Antwortvorlage für englischsprachige Ansprechpartner", async () => {
    const template = await prisma.replyTemplate.create({ data: { name: "Erinnerung", bodyHtml: "<p>Wir warten auf Ihre Rückmeldung zu {{ticket.number}}.</p>", bodyHtmlEn: "<p>We are waiting for your reply regarding {{ticket.number}}.</p>" } });
    await newRule(f.adminCtx, {
      name: "Erinnerung",
      trigger: "TIME_ELAPSED",
      triggerConfig: { time: { kind: "STATUS_SINCE", status: "PENDING", amount: 3, unit: "BUSINESS_DAYS" } },
      actions: [{ type: "EMAIL_CUSTOMER", templateId: template.id }],
      allowCustomerEmail: true,
    });
    await setContactLanguage(f.contactA.id, "EN");
    const t = await createTicket(f.agentCtx, ticketInput(f, { assigneeId: f.agent.id }));
    await addComment(f.agentCtx, t.id, createCommentSchema.parse({ kind: "PUBLIC_REPLY", bodyHtml: html("Please send a screenshot."), setStatus: "PENDING", email: { send: true, to: ["anna@alpha.example"], cc: [] } }));
    const ago = (d: number) => new Date(Date.now() - d * 86_400_000);
    await prisma.ticket.update({ where: { id: t.id }, data: { createdAt: ago(11), lastCustomerMessageAt: ago(11), lastAgentReplyAt: ago(10), statusChangedAt: ago(10) } });
    await drain();
    expect(await processTimeRules()).toEqual({ applied: 1 });
    await drain();
    const reminder = fake.sent.find((m) => m.bodyHtml.includes("We are waiting"))!;
    expect(reminder.subject).toMatch(/^RE: /);
    expect(reminder.bodyHtml).toContain(`regarding SD-${t.number}`);
    expect(reminder.bodyHtml).toContain("Kind regards");
  });
});

describe("Sprachen: Kundenportal", () => {
  function portalRequest(path: string, token: string, cookie = "") {
    return new NextRequest(`http://localhost:3000${path}`, { headers: { host: "localhost:3000", cookie: `${PORTAL_SESSION_COOKIE}=${token}${cookie ? `; ${cookie}` : ""}` } });
  }

  it("Sprache der Sitzung aus dem Ansprechpartner; Wahl im Portal geht vor; Antwortzeit auf Englisch", async () => {
    await prisma.contact.update({ where: { id: f.contactA.id }, data: { portalAccess: true } });
    await prisma.slaTarget.updateMany({ where: { policyId: f.sla.id, priority: "NORMAL" }, data: { firstResponseMinutes: 240 } });
    const t = await createTicket(f.agentCtx, ticketInput(f));
    const { token } = await createPortalSession({ contactId: f.contactA.id, authMethod: "DEV" });
    expect((await resolvePortalSession(token))!.contact.language).toBe("DE");
    await prisma.organization.update({ where: { id: f.orgA.id }, data: { defaultLanguage: "EN" } });
    expect((await resolvePortalSession(token))!.contact.language).toBe("EN");

    const read = async (cookie = "") => (await (await portalTicketRoute(portalRequest(`/api/portal/tickets/${t.number}`, token, cookie), { params: Promise.resolve({ number: String(t.number) }) })).json()) as { expectedResponse: { firstResponse: string } | null };
    expect((await read()).expectedResponse?.firstResponse).toBe("4 hours");
    expect((await read(`${PORTAL_LANG_COOKIE}=de`)).expectedResponse?.firstResponse).toBe("4 Stunden");
  });
});
