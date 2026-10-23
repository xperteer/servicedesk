import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as surveyTicketGet, POST as surveyTicketPost } from "@/app/api/portal/tickets/[number]/survey/route";
import { GET as portalTicketRoute } from "@/app/api/portal/tickets/[number]/route";
import { POST as solveRoute } from "@/app/api/portal/tickets/[number]/solve/route";
import { GET as surveyGet, POST as surveyPost } from "@/app/api/portal/umfrage/[token]/route";
import { GET as surveySettingsGet, PATCH as surveySettingsPatch } from "@/app/api/v1/admin/survey/route";
import { ruleCtx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { PORTAL_SESSION_COOKIE } from "@/lib/portal-host";
import { setOutboundSleep } from "@/modules/mail/outbound";
import { createPortalSession } from "@/modules/portal/session";
import { surveyPageBase, updateSurveySettings, loadSurveySettings, queueSurveyForSolvedTicket } from "@/modules/survey/service";
import { SURVEY_TOKEN_MARKER } from "@/modules/survey/template";
import { signSurveyToken } from "@/modules/survey/token";
import { addComment, createTicket, getTicket, getTimeline, systemUpdateTicket, updateTicket } from "@/modules/tickets/service";
import { deleteTicket } from "@/modules/tickets/trash";
import { dispatchOutbox } from "@/worker/jobs";
import type { FakeGraph } from "../support/fake-graph";
import { callRoute } from "./api-helpers";
import { seedFixtures, type Fixtures } from "./helpers";
import { createMailbox, notificationsOf, publicReply, startFakeGraph, stopFakeGraph, ticketInput } from "./mail-helpers";

let fake: FakeGraph;
let f: Fixtures;
const DAY = 86_400_000;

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
  fake.messages.clear();
  fake.sent.length = 0;
  fake.clearFailures();
  fake.resetLog();
  await createMailbox(fake);
});

const enable = (extra: { intervalDays?: number } = {}) => updateSurveySettings(f.adminCtx, { enabled: true, ...extra });

/** Ticket mit Austausch (öffentliche Antwort) anlegen und lösen; danach die Outbox abarbeiten (Umfrage vormerken und senden). */
async function solvedTicket(overrides: object = {}, now = new Date()) {
  const ticket = await createTicket(f.agentCtx, ticketInput(f, overrides), new Date(now.getTime() - 3_600_000));
  await addComment(f.agentCtx, ticket.id, publicReply("Bitte prüfen Sie es erneut."), new Date(now.getTime() - 1_800_000));
  await updateTicket(f.agentCtx, ticket.id, { status: "SOLVED" }, now);
  await dispatchOutbox();
  await dispatchOutbox();
  return ticket;
}

async function tokenFor(ticketId: string) {
  const survey = await prisma.satisfactionSurvey.findUniqueOrThrow({ where: { ticketId } });
  return { survey, token: signSurveyToken((await loadSurveySettings()).tokenSecret, survey.id, survey.expiresAt) };
}

function publicRequest(token: string, init: { method?: string; body?: unknown; origin?: string } = {}) {
  const method = init.method ?? "GET";
  return new NextRequest(`http://localhost:3000/api/portal/umfrage/${token}`, {
    method,
    headers: { host: "localhost:3000", ...(method !== "GET" ? { origin: init.origin ?? "http://localhost:3000", "content-type": "application/json" } : {}), "x-forwarded-for": "203.0.113.9" },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
}
const params = <P extends Record<string, string>>(p: P) => ({ params: Promise.resolve(p) });

describe("Zufriedenheitsumfrage per E-Mail", () => {
  it("ist ausgeschaltet, bis ein Administrator sie einschaltet – dann genau eine Umfrage je gelöstem Ticket", async () => {
    const before = await solvedTicket();
    expect(await prisma.satisfactionSurvey.count()).toBe(0);
    expect(await prisma.mailMessage.count({ where: { isSurvey: true } })).toBe(0);
    expect(before).toBeTruthy();

    // Einschalten übernimmt den Vorschlag als Text; nur Administratoren dürfen das.
    expect((await callRoute(surveySettingsPatch, f.agent, { method: "PATCH", body: { enabled: true } })).status).toBe(403);
    const settings = await callRoute(surveySettingsPatch, f.admin, { method: "PATCH", body: { enabled: true } });
    expect(settings.status).toBe(200);
    expect(settings.json).toMatchObject({ enabled: true, intervalDays: 14, mailEnabled: true, validDays: 30, changeDays: 7 });
    expect(settings.json.bodyHtml).toContain("{{ticket.subject}}");
    expect((await callRoute(surveySettingsGet, f.admin)).json.example.footerHtml).toContain(`${surveyPageBase()}/umfrage/${SURVEY_TOKEN_MARKER}?bewertung=zufrieden`);

    const ticket = await solvedTicket();
    const surveys = await prisma.satisfactionSurvey.findMany();
    expect(surveys).toHaveLength(1);
    expect(surveys[0]).toMatchObject({ ticketId: ticket.id, contactId: f.contactA.id, channel: "EMAIL", rating: null });
    expect(surveys[0]!.expiresAt.getTime() - surveys[0]!.sentAt.getTime()).toBe(30 * DAY);

    // Gespeichert ist nur der Platzhalter – das Token steht erst in der gesendeten E-Mail.
    const mail = await prisma.mailMessage.findFirstOrThrow({ where: { isSurvey: true } });
    expect(mail).toMatchObject({ status: "SENT", ticketId: ticket.id, commentId: surveys[0]!.commentId });
    expect(mail.subject).toBe(`Wie zufrieden waren Sie? – Lieferscheindruck verschoben [SD-${(await getTicket(f.adminCtx, ticket.id)).number}]`);
    expect(mail.bodyHtml).toContain(SURVEY_TOKEN_MARKER);
    expect(fake.sent).toHaveLength(1); // die öffentliche Antwort ging ohne E-Mail
    const sent = fake.sent[0]!;
    expect(sent.to).toEqual(["anna@alpha.example"]);
    expect(sent.headers).toContainEqual({ name: "x-auto-response-suppress", value: "All" });
    expect(sent.bodyHtml).not.toContain(SURVEY_TOKEN_MARKER);
    const { token } = await tokenFor(ticket.id);
    expect(sent.bodyHtml).toContain(`/umfrage/${token}?bewertung=zufrieden`);
    expect(sent.bodyHtml).toContain(`/umfrage/${token}?bewertung=unzufrieden`);
    expect(sent.bodyHtml).toContain("automatisch gesendet");

    // Im Verlauf als Nachricht des Systems mit E-Mail „Zufriedenheitsumfrage“; erneutes Lösen erzeugt keine zweite.
    const timeline = await getTimeline(f.adminCtx, ticket.id);
    const comment = timeline.comments.find((c) => c.id === surveys[0]!.commentId)!;
    expect(comment).toMatchObject({ authorType: "SYSTEM", visibility: "PUBLIC" });
    expect(comment.mail).toMatchObject({ direction: "OUTBOUND", survey: true });
    await updateTicket(f.agentCtx, ticket.id, { status: "OPEN" });
    await updateTicket(f.agentCtx, ticket.id, { status: "SOLVED" });
    await dispatchOutbox();
    expect(await prisma.satisfactionSurvey.count()).toBe(1);
    expect(await queueSurveyForSolvedTicket(ticket.id)).toEqual({ queued: false, reason: "already_surveyed" });
    expect(await prisma.auditLog.count({ where: { action: "survey.send" } })).toBe(1);
  });

  it("gilt auch, wenn eine Regel oder der Worker löst – aber nicht für Ausnahmen", async () => {
    await enable();
    // Regel löst
    const byRule = await createTicket(f.agentCtx, ticketInput(f));
    await addComment(f.agentCtx, byRule.id, publicReply("Antwort"));
    await systemUpdateTicket(ruleCtx({ id: "regel", name: "Automatisch lösen" }), byRule.id, { status: "SOLVED" });
    await dispatchOutbox();
    expect(await prisma.satisfactionSurvey.count({ where: { ticketId: byRule.id } })).toBe(1);

    // Derselbe Ansprechpartner innerhalb des Abstands: keine zweite Umfrage.
    const again = await solvedTicket();
    expect(await prisma.satisfactionSurvey.count({ where: { ticketId: again.id } })).toBe(0);
    expect(await queueSurveyForSolvedTicket(again.id)).toEqual({ queued: false, reason: "recently_surveyed" });

    // Rein intern (kein Austausch), Kunde ausgenommen, Ansprechpartner ohne Adresse, Papierkorb.
    await prisma.satisfactionSurvey.deleteMany();
    const internal = await createTicket(f.agentCtx, ticketInput(f, { contactId: null }));
    await updateTicket(f.agentCtx, internal.id, { contactId: f.contactA.id });
    await updateTicket(f.agentCtx, internal.id, { status: "SOLVED" });
    expect(await queueSurveyForSolvedTicket(internal.id)).toEqual({ queued: false, reason: "internal_only" });

    const excluded = await createTicket(f.agentCtx, ticketInput(f, { organizationId: f.orgB.id, contactId: f.contactB.id }));
    await addComment(f.agentCtx, excluded.id, publicReply("Antwort"));
    await updateTicket(f.agentCtx, excluded.id, { status: "SOLVED" });
    await prisma.organization.update({ where: { id: f.orgB.id }, data: { surveyOptOut: true } });
    expect(await queueSurveyForSolvedTicket(excluded.id)).toEqual({ queued: false, reason: "organization_excluded" });

    await prisma.contact.update({ where: { id: f.contactA.id }, data: { email: null } });
    const noMail = await createTicket(f.agentCtx, ticketInput(f));
    await addComment(f.agentCtx, noMail.id, publicReply("Antwort"));
    await updateTicket(f.agentCtx, noMail.id, { status: "SOLVED" });
    expect(await queueSurveyForSolvedTicket(noMail.id)).toEqual({ queued: false, reason: "no_email" });

    await prisma.contact.update({ where: { id: f.contactA.id }, data: { email: "anna@alpha.example" } });
    const trashed = await createTicket(f.agentCtx, ticketInput(f));
    await addComment(f.agentCtx, trashed.id, publicReply("Antwort"));
    await updateTicket(f.agentCtx, trashed.id, { status: "SOLVED" });
    await deleteTicket(f.agentCtx, trashed.id);
    expect(await queueSurveyForSolvedTicket(trashed.id)).toEqual({ queued: false, reason: "trash" });

    // Ein inzwischen wieder geöffnetes Ticket erhält keine Umfrage mehr.
    const reopened = await createTicket(f.agentCtx, ticketInput(f, { organizationId: f.orgA.id }));
    await addComment(f.agentCtx, reopened.id, publicReply("Antwort"));
    await updateTicket(f.agentCtx, reopened.id, { status: "SOLVED" });
    await updateTicket(f.agentCtx, reopened.id, { status: "OPEN" });
    expect(await queueSurveyForSolvedTicket(reopened.id)).toEqual({ queued: false, reason: "not_solved" });
  });
});

describe("Öffentliche Umfrageseite", () => {
  it("speichert nichts beim Aufruf des Links (GET) – erst „Bewertung senden“ (POST)", async () => {
    await enable();
    const ticket = await solvedTicket();
    const { survey, token } = await tokenFor(ticket.id);

    // E-Mail-Programme rufen Links vorab auf: mehrfaches GET ändert nichts.
    for (let i = 0; i < 3; i++) {
      const res = await surveyGet(publicRequest(`${token}`), params({ token }));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ state: "open", rating: null, ticket: { subject: "Lieferscheindruck verschoben" } });
    }
    expect(await prisma.satisfactionSurvey.findUniqueOrThrow({ where: { id: survey.id } })).toMatchObject({ rating: null, respondedAt: null });
    expect(await prisma.auditLog.count({ where: { action: "survey.respond" } })).toBe(0);

    // Fremder Ursprung, ungültiges Token, fehlende Bewertung
    expect((await surveyPost(publicRequest(token, { method: "POST", body: { rating: "SATISFIED" }, origin: "https://evil.example" }), params({ token }))).status).toBe(403);
    const forged = `${survey.id}.${token.split(".")[1]}.${"A".repeat(43)}`;
    expect((await surveyPost(publicRequest(forged, { method: "POST", body: { rating: "SATISFIED" } }), params({ token: forged }))).status).toBe(404);
    expect((await surveyGet(publicRequest(forged), params({ token: forged })).then((r) => r.json()))).toEqual({ state: "invalid" });
    expect((await surveyPost(publicRequest(token, { method: "POST", body: { feedback: "x" } }), params({ token }))).status).toBe(400);

    const res = await surveyPost(publicRequest(token, { method: "POST", body: { rating: "SATISFIED", feedback: "  Schnelle Hilfe, danke!  " } }), params({ token }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ state: "changeable", rating: "SATISFIED", feedback: "Schnelle Hilfe, danke!" });
    const stored = await prisma.satisfactionSurvey.findUniqueOrThrow({ where: { id: survey.id } });
    expect(stored).toMatchObject({ rating: "SATISFIED", feedback: "Schnelle Hilfe, danke!" });
    expect(stored.firstRespondedAt).toEqual(stored.respondedAt);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "survey.respond" } });
    expect(log).toMatchObject({ actorType: "SYSTEM", ticketId: ticket.id, ip: "203.0.113.9" });
    expect(log.metadata).toMatchObject({ rating: "SATISFIED", previousRating: null, via: "link", feedback: true });
    expect(JSON.stringify(log.metadata)).not.toContain("Schnelle Hilfe");

    // In der Ticketansicht (intern) sichtbar.
    expect((await getTicket(f.agentCtx, ticket.id)).survey).toMatchObject({ channel: "EMAIL", rating: "SATISFIED", feedback: "Schnelle Hilfe, danke!", changed: false });
  });

  it("lässt die Bewertung 7 Tage lang ändern, meldet „Unzufrieden“ einmal und läuft nach 30 Tagen ab", async () => {
    await enable();
    // Wer antwortet, übernimmt: Bearbeiter ist der Agent.
    const ticket = await solvedTicket();
    const { survey, token } = await tokenFor(ticket.id);
    const { respondToSurveyByToken, getSurveyByToken } = await import("@/modules/survey/service");
    const t0 = new Date(survey.sentAt.getTime() + DAY);

    await respondToSurveyByToken(token, { rating: "UNSATISFIED", feedback: "Hat zu lange gedauert." }, {}, t0);
    await respondToSurveyByToken(token, { rating: "SATISFIED" }, {}, new Date(t0.getTime() + DAY));
    await respondToSurveyByToken(token, { rating: "UNSATISFIED" }, {}, new Date(t0.getTime() + 2 * DAY));
    const notes = (await notificationsOf(f.agent.id)).filter((n) => n.type === "SURVEY_UNSATISFIED");
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ ticketId: ticket.id, title: "Kunde ist unzufrieden" });
    expect(notes[0]!.body).toContain("Hat zu lange gedauert.");
    expect((await getTicket(f.agentCtx, ticket.id)).survey).toMatchObject({ rating: "UNSATISFIED", feedback: null, changed: true });

    // Nach 7 Tagen ab der ersten Bewertung endgültig.
    await expect(respondToSurveyByToken(token, { rating: "NEUTRAL" }, {}, new Date(t0.getTime() + 7 * DAY))).rejects.toMatchObject({ status: 409 });
    expect(await getSurveyByToken(token, new Date(t0.getTime() + 8 * DAY))).toMatchObject({ state: "final", rating: "UNSATISFIED" });

    // Eine unbeantwortete Umfrage läuft nach 30 Tagen ab.
    await prisma.satisfactionSurvey.update({ where: { id: survey.id }, data: { rating: null, feedback: null, respondedAt: null, firstRespondedAt: null } });
    const expired = new Date(survey.sentAt.getTime() + 30 * DAY);
    expect(await getSurveyByToken(token, expired)).toMatchObject({ state: "expired" });
    await expect(respondToSurveyByToken(token, { rating: "SATISFIED" }, {}, expired)).rejects.toMatchObject({ status: 409 });
  });
});

describe("Zufriedenheitsumfrage im Kundenportal", () => {
  it("„Problem gelöst“ zeigt die Umfrage direkt an – ohne E-Mail; die Umfrage-E-Mail erscheint nicht als Nachricht", async () => {
    await enable();
    await prisma.contact.update({ where: { id: f.contactA.id }, data: { portalAccess: true } });
    const token = (await createPortalSession({ contactId: f.contactA.id, authMethod: "DEV" })).token;
    const ticket = await createTicket(f.agentCtx, ticketInput(f));
    await addComment(f.agentCtx, ticket.id, publicReply("Bitte testen."));
    const number = String((await getTicket(f.adminCtx, ticket.id)).number);
    const portal = (method = "GET", body?: unknown) =>
      new NextRequest(`http://localhost:3000/api/portal/tickets/${number}/survey`, {
        method,
        headers: { host: "localhost:3000", cookie: `${PORTAL_SESSION_COOKIE}=${token}`, ...(body ? { origin: "http://localhost:3000", "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });

    expect(await (await surveyTicketGet(portal(), params({ number }))).json()).toEqual({ survey: null });
    const solve = await solveRoute(new NextRequest(`http://localhost:3000/api/portal/tickets/${number}/solve`, { method: "POST", headers: { host: "localhost:3000", origin: "http://localhost:3000", cookie: `${PORTAL_SESSION_COOKIE}=${token}` } }), params({ number }));
    expect(solve.status).toBe(200);
    await dispatchOutbox();
    await dispatchOutbox();
    expect(await prisma.satisfactionSurvey.findUniqueOrThrow({ where: { ticketId: ticket.id } })).toMatchObject({ channel: "PORTAL", commentId: null });
    expect(await prisma.mailMessage.count({ where: { isSurvey: true } })).toBe(0);

    const detail = await (await portalTicketRoute(new NextRequest(`http://localhost:3000/api/portal/tickets/${number}`, { headers: { host: "localhost:3000", cookie: `${PORTAL_SESSION_COOKIE}=${token}` } }), params({ number }))).json();
    expect(detail.survey).toMatchObject({ state: "open", rating: null });
    expect(detail.expectedResponse).toBeNull();

    const res = await surveyTicketPost(portal("POST", { rating: "NEUTRAL", feedback: "Geht so." }), params({ number }));
    expect(res.status).toBe(200);
    expect(await prisma.satisfactionSurvey.findUniqueOrThrow({ where: { ticketId: ticket.id } })).toMatchObject({ rating: "NEUTRAL", feedback: "Geht so." });
    expect(await prisma.auditLog.findFirstOrThrow({ where: { action: "survey.respond" } })).toMatchObject({ actorType: "CONTACT", actorContactId: f.contactA.id });

    // Ein anderer Ansprechpartner derselben Firma sieht die Umfrage nicht.
    const other = await prisma.contact.create({ data: { organizationId: f.orgA.id, lastName: "Zweiter", email: "zweiter@alpha.example", portalAccess: true, portalSeesAllCompanyTickets: true } });
    const otherToken = (await createPortalSession({ contactId: other.id, authMethod: "DEV" })).token;
    const otherReq = new NextRequest(`http://localhost:3000/api/portal/tickets/${number}/survey`, { headers: { host: "localhost:3000", cookie: `${PORTAL_SESSION_COOKIE}=${otherToken}` } });
    expect(await (await surveyTicketGet(otherReq, params({ number }))).json()).toEqual({ survey: null });
  });

  it("blendet die Umfrage-E-Mail im Portal aus und nennt die erwartete Antwortzeit", async () => {
    await enable();
    await prisma.contact.update({ where: { id: f.contactA.id }, data: { portalAccess: true } });
    const token = (await createPortalSession({ contactId: f.contactA.id, authMethod: "DEV" })).token;
    const open = await createTicket(f.agentCtx, ticketInput(f, { priority: "HIGH" }));
    const openNumber = String((await getTicket(f.adminCtx, open.id)).number);
    const read = async (number: string) => (await portalTicketRoute(new NextRequest(`http://localhost:3000/api/portal/tickets/${number}`, { headers: { host: "localhost:3000", cookie: `${PORTAL_SESSION_COOKIE}=${token}` } }), params({ number }))).json();
    const waiting = await read(openNumber);
    expect(waiting.expectedResponse).toMatchObject({ firstResponse: "2 Stunden", businessHours: "Mo–Fr 8:00–17:00 Uhr" });
    expect(new Date(waiting.expectedResponse.dueAt)).toEqual((await prisma.ticket.findUniqueOrThrow({ where: { id: open.id } })).firstResponseDueAt);

    const solved = await solvedTicket();
    const detail = await read(String((await getTicket(f.adminCtx, solved.id)).number));
    expect(detail.expectedResponse).toBeNull();
    expect(detail.survey).toMatchObject({ state: "open" });
    expect(detail.messages.map((m: { bodyHtml: string }) => m.bodyHtml).join(" ")).not.toContain("Wie zufrieden");
    expect(detail.messages.map((m: { bodyHtml: string }) => m.bodyHtml).join(" ")).not.toContain("umfrage");
  });
});
