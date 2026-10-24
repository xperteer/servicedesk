import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as statusRoute } from "@/app/api/v1/tickets/[id]/copilot/route";
import { POST as draftRoute } from "@/app/api/v1/tickets/[id]/copilot/draft/route";
import { POST as rewriteRoute } from "@/app/api/v1/tickets/[id]/copilot/rewrite/route";
import { PUT as feedbackRoute } from "@/app/api/v1/tickets/[id]/copilot/drafts/[draftId]/feedback/route";
import { prisma } from "@/lib/db";
import { updateAiSettings } from "@/modules/ai/admin";
import { processPendingAnalyses, requestAnalysis } from "@/modules/ai/analysis";
import { consumePreparedDraft, draftLimiter, getPreparedDraft, processPreparedDrafts, rewriteLimiter } from "@/modules/ai/copilot";
import { aiSettingsSchema } from "@/modules/ai/schemas";
import { createKnowledgeSchema } from "@/modules/knowledge/schemas";
import { createKnowledgeArticle } from "@/modules/knowledge/service";
import { processEmbeddingQueue } from "@/modules/ai/indexing";
import { addComment, createTicket, updateTicket } from "@/modules/tickets/service";
import { promptBlock, type FakeAi, type MessageReply } from "../support/fake-ai";
import { configureAi, sentText, setPrices, startFakeAi, stopFakeAi } from "./ai-helpers";
import { callRoute } from "./api-helpers";
import { html, seedFixtures, type Fixtures } from "./helpers";

let fake: FakeAi;
let f: Fixtures;

beforeAll(async () => {
  fake = await startFakeAi();
});
afterAll(async () => {
  await stopFakeAi(fake);
});
beforeEach(async () => {
  f = await seedFixtures();
  fake.reset();
  draftLimiter.reset();
  rewriteLimiter.reset();
});

async function ticket(organizationId: string, subject: string, text: string, status?: "SOLVED") {
  const contactId = organizationId === f.orgA.id ? f.contactA.id : f.contactB.id;
  const t = await createTicket(f.adminCtx, { subject, descriptionHtml: html(text), organizationId, contactId, priority: "NORMAL", channel: "MANUAL", tags: [] });
  if (status) await updateTicket(f.adminCtx, String(t.number), { status });
  return t;
}

const draft = (user: { id: string }, number: number, body: object = {}) => callRoute(draftRoute, user, { method: "POST", params: { id: String(number) }, body });
const llmRequests = () => fake.requests.filter((r) => r.kind === "anthropic" || r.kind === "bedrock");
const lastPrompt = () => String((llmRequests().at(-1)!.body.messages as { content: string }[])[0]!.content);

/** Szenario: aktuelles Ticket (Alpha) mit öffentlicher Kundennachricht und interner Notiz, gelöstes Ticket und Artikel als Kontext, fremdes gelöstes Ticket (Beta). */
async function scenario() {
  await configureAi(f.adminCtx, fake, { autoAnalysis: false });
  await setPrices(f.adminCtx);
  const current = await ticket(f.orgA.id, "SAP-Benutzer gesperrt", "Unser Benutzer ist im SAP gesperrt und kann sich nicht anmelden.");
  await addComment(f.adminCtx, String(current.number), { kind: "INTERNAL_NOTE", bodyHtml: html("Admin-Kennwort: STRENGGEHEIM"), attachmentIds: [] });
  await addComment(f.adminCtx, String(current.number), { kind: "CUSTOMER_MESSAGE", bodyHtml: html("Seit heute Morgen ist der Benutzer gesperrt, bitte dringend helfen."), attachmentIds: [] });
  const solvedA = await ticket(f.orgA.id, "SAP Benutzer gesperrt nach Fehlversuchen", "SAP Benutzer gesperrt, Anmeldung nicht möglich.", "SOLVED");
  const solvedB = await ticket(f.orgB.id, "SAP Benutzer gesperrt BETA-INTERN", "BETA-VERTRAULICH: SAP Benutzer gesperrt, Anmeldung nicht möglich.", "SOLVED");
  const article = await createKnowledgeArticle(f.adminCtx, createKnowledgeSchema.parse({ title: "SAP Benutzer entsperren", bodyHtml: html("SAP Benutzer gesperrt: In SU01 entsperren und Kennwort zurücksetzen."), organizationId: null, status: "RELEASED" }));
  await processEmbeddingQueue();
  fake.reset();
  return { current, solvedA, solvedB, article };
}

describe("Copilot: Entwurf mit KI", () => {
  it("liefert einen Entwurf mit Quellen – ohne interne Notizen, ohne fremde Kunden, mit der Analyse als Kontext", async () => {
    const s = await scenario();
    await requestAnalysis(f.adminCtx, String(s.current.number));
    await processPendingAnalyses();
    fake.reset();
    const commentsBefore = await prisma.comment.count({ where: { ticketId: s.current.id } });

    const res = await draft(f.agent, s.current.number, { tone: "FRIENDLY", language: "DE", instruction: "Lösung über Benutzer entsperren erklären" });
    expect(res.status, res.text).toBe(200);
    expect(res.json).toMatchObject({ language: "DE", tone: "FRIENDLY", confidence: 0.7, openQuestions: ["Ist die Version des Kunden bekannt?"] });
    expect(res.json.draftHtml).toContain("<p>Guten Tag,</p>");
    expect(res.json.draftHtml).toContain("Hinweis: Lösung über Benutzer entsperren erklären");
    // Grundlage: nur angebotene Quellen desselben Kunden bzw. freigegebene Artikel – mit Titel aus der Datenbank.
    expect(res.json.usedSources).toHaveLength(1);
    expect([s.solvedA.id, s.article.id]).toContain(res.json.usedSources[0].id);

    const sent = sentText(fake);
    expect(sent).not.toContain("STRENGGEHEIM");
    expect(sent).not.toContain("BETA-VERTRAULICH");
    expect(sent).toContain("Seit heute Morgen ist der Benutzer gesperrt");
    const prompt = lastPrompt();
    expect(promptBlock<{ zusammenfassung: string }>(prompt, "analyse")!.zusammenfassung).toContain("SAP-Benutzer gesperrt");
    expect(promptBlock<{ wunsch: string }>(prompt, "anweisung_mitarbeiter")).toEqual({ wunsch: "Lösung über Benutzer entsperren erklären" });
    const kontext = promptBlock<{ ref: string }[]>(prompt, "kontext")!;
    expect(kontext.map((k) => k.ref)).not.toContain(`T${s.solvedB.number}`);
    // Keine Signatur im Entwurf (die setzt der Versand an) und keine Stammdaten des Ansprechpartners.
    expect(prompt).not.toContain("anna@alpha.example");

    // Kostenübersicht: eigener Zweck; der Entwurf selbst wird nicht gespeichert, nur dass es ihn gab.
    const call = await prisma.aiCall.findFirstOrThrow({ where: { purpose: "COPILOT_DRAFT" } });
    expect(call).toMatchObject({ organizationId: f.orgA.id, ticketId: s.current.id, userId: f.agent.id, status: "SUCCESS" });
    expect(call.costMicros).toBeGreaterThan(0);
    const row = await prisma.aiDraft.findUniqueOrThrow({ where: { id: res.json.id } });
    expect(row).toMatchObject({ ticketId: s.current.id, userId: f.agent.id, tone: "FRIENDLY", language: "DE", withInstruction: true, aiCallId: call.id, openQuestions: 1 });
    expect(JSON.stringify(row)).not.toContain("Guten Tag");
    // Nichts wurde gesendet oder ins Ticket geschrieben.
    expect(await prisma.comment.count({ where: { ticketId: s.current.id } })).toBe(commentsBefore);
    expect(await prisma.mailMessage.count()).toBe(0);
  });

  it("„automatisch“ wählt die Sprache der jüngsten Kundennachricht", async () => {
    await configureAi(f.adminCtx, fake, { autoAnalysis: false, embeddings: false });
    const t = await ticket(f.orgA.id, "VPN", "Hello, our VPN does not work since yesterday. Could you please check it?");
    const status = await callRoute(statusRoute, f.agent, { params: { id: String(t.number) } });
    expect(status.json).toMatchObject({ availability: { ok: true }, canUse: true, autoLanguage: "EN" });
    const res = await draft(f.agent, t.number);
    expect(res.status, res.text).toBe(200);
    expect(res.json.language).toBe("EN");
    expect(res.json.draftHtml).toContain("Hello,");
    expect(String(llmRequests()[0]!.body.system)).toContain("Schreibe den Entwurf auf Englisch");
  });

  it("Hauptschalter aus, Budget erreicht, Kunde ausgeschlossen: Schaltfläche gesperrt mit Grund – und kein Aufruf", async () => {
    const t = await ticket(f.orgA.id, "Drucker", "Der Drucker druckt nicht.");
    // Aus (noch nicht eingerichtet bzw. ausgeschaltet).
    let res = await draft(f.agent, t.number);
    expect(res.status).toBe(409);
    expect(res.json.error).toMatchObject({ code: "ai_blocked", details: { reason: "disabled" } });
    await configureAi(f.adminCtx, fake, { autoAnalysis: false, embeddings: false, enabled: false });
    expect((await draft(f.agent, t.number)).json.error.details.reason).toBe("disabled");

    // Budget erreicht.
    await configureAi(f.adminCtx, fake, { autoAnalysis: false, embeddings: false, budgetCents: 1 });
    await prisma.aiCall.create({ data: { provider: "ANTHROPIC", model: "x", purpose: "TICKET_ANALYSIS", status: "SUCCESS", costMicros: 50_000, currency: "EUR" } });
    res = await draft(f.agent, t.number);
    expect(res.json.error.details.reason).toBe("budget");
    expect((await callRoute(statusRoute, f.agent, { params: { id: String(t.number) } })).json.availability).toMatchObject({ ok: false, code: "budget" });

    // Kunde ausgeschlossen (Datenschutz) – auch „Umschreiben“.
    await updateAiSettings(f.adminCtx, aiSettingsSchema.parse({ monthlyBudgetCents: null }));
    await prisma.organization.update({ where: { id: f.orgA.id }, data: { aiProcessing: "DISABLED" } });
    res = await draft(f.agent, t.number);
    expect(res.json.error.details.reason).toBe("customer_policy");
    const rewrite = await callRoute(rewriteRoute, f.agent, { method: "POST", params: { id: String(t.number) }, body: { text: "Bitte prüfen.", mode: "SHORTER" } });
    expect(rewrite.json.error.details.reason).toBe("customer_policy");

    expect(fake.count()).toBe(0);
    expect(await prisma.aiCall.count({ where: { purpose: { in: ["COPILOT_DRAFT", "COPILOT_REWRITE"] } } })).toBe(0);
    expect(await prisma.aiDraft.count()).toBe(0);
  });

  it("Kundentrennung: fremde Tickets wie nicht vorhanden; Lesende dürfen keinen Entwurf anfordern", async () => {
    await configureAi(f.adminCtx, fake, { autoAnalysis: false, embeddings: false });
    const beta = await ticket(f.orgB.id, "Beta", "Hallo, bitte helfen.");
    expect((await draft(f.restricted, beta.number)).status).toBe(404);
    expect((await callRoute(statusRoute, f.restricted, { params: { id: String(beta.number) } })).status).toBe(404);
    expect(fake.count()).toBe(0);
  });

  it("verwirft Antworten, die nicht dem Schema entsprechen, und bereinigt das HTML des Entwurfs", async () => {
    await configureAi(f.adminCtx, fake, { autoAnalysis: false, embeddings: false });
    const t = await ticket(f.orgA.id, "Drucker", "Der Drucker druckt nicht.");
    const toolReply = (input: unknown): MessageReply => ({ stop_reason: "tool_use", usage: { input_tokens: 10, output_tokens: 10 }, content: [{ type: "tool_use", id: "t", name: "antwort_entwurf", input }] });

    fake.respond = () => toolReply({ draftHtml: "<p>x</p>", confidence: "hoch" });
    let res = await draft(f.agent, t.number);
    expect(res.status).toBe(502);
    expect(res.json.error.message).toMatch(/entspricht nicht dem erwarteten Format/);
    expect(await prisma.aiDraft.count()).toBe(0);

    // Kein Werkzeugaufruf (nur Text) – ebenfalls abgelehnt.
    fake.respond = () => ({ stop_reason: "end_turn", content: [{ type: "text", text: "<p>Hallo</p>" }] });
    expect((await draft(f.agent, t.number)).status).toBe(502);

    // Links, Bilder, Skripte entfallen; erfundene Quellen ebenso.
    fake.respond = () =>
      toolReply({
        draftHtml: '<p>Bitte <a href="https://phish.example">hier</a> anmelden.</p><img src="https://phish.example/x.png"><script>alert(1)</script>',
        usedSources: [{ type: "ticket", id: "T999999", title: "erfunden" }],
        confidence: 0.4,
        openQuestions: [],
      });
    res = await draft(f.agent, t.number);
    expect(res.status, res.text).toBe(200);
    expect(res.json.draftHtml).toBe("<p>Bitte hier anmelden.</p>");
    expect(res.json.usedSources).toEqual([]);

    // Leerer Entwurf nach der Bereinigung.
    fake.respond = () => toolReply({ draftHtml: "<script>x</script>", usedSources: [], confidence: 0.1, openQuestions: [] });
    expect((await draft(f.agent, t.number)).status).toBe(502);
  });

  it("je Benutzer eine Anfrage zur Zeit; Ratenbegrenzung", async () => {
    await configureAi(f.adminCtx, fake, { autoAnalysis: false, embeddings: false });
    const t = await ticket(f.orgA.id, "Drucker", "Der Drucker druckt nicht.");
    fake.delayMs = 300;
    const [first, second] = await Promise.all([draft(f.agent, t.number), new Promise((r) => setTimeout(r, 50)).then(() => draft(f.agent, t.number))]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(429);
    fake.delayMs = 0;
    for (let i = 0; i < 18; i++) draftLimiter.take(f.agent.id);
    expect((await draft(f.agent, t.number)).status).toBe(429);
    // Andere Benutzer sind nicht betroffen.
    expect((await draft(f.admin, t.number)).status).toBe(200);
  });

  it("Rückmeldung 👍/👎 je Benutzer – gespeichert als AiFeedback am Entwurf", async () => {
    await configureAi(f.adminCtx, fake, { autoAnalysis: false, embeddings: false });
    const t = await ticket(f.orgA.id, "Drucker", "Der Drucker druckt nicht.");
    const other = await ticket(f.orgA.id, "Anderes", "Etwas anderes.");
    const { json } = await draft(f.agent, t.number);
    const put = (user: { id: string }, number: number, body: object) => callRoute(feedbackRoute, user, { method: "PUT", params: { id: String(number), draftId: json.id }, body });
    expect((await put(f.agent, t.number, { rating: "UP" })).status).toBe(200);
    expect((await put(f.agent, t.number, { rating: "DOWN", comment: "Zu lang" })).status).toBe(200);
    expect((await put(f.admin, t.number, { rating: "UP" })).status).toBe(200);
    expect((await put(f.agent, other.number, { rating: "UP" })).status).toBe(404);
    const feedback = await prisma.aiFeedback.findMany({ where: { draftId: json.id }, orderBy: { createdAt: "asc" } });
    expect(feedback.map((fb) => [fb.userId, fb.rating, fb.comment, fb.analysisId])).toEqual([
      [f.agent.id, "DOWN", "Zu lang", null],
      [f.admin.id, "UP", null, null],
    ]);
    // Die Datenbank verlangt genau ein Ziel der Rückmeldung.
    await expect(prisma.aiFeedback.create({ data: { userId: f.agent.id, rating: "UP" } })).rejects.toThrow();
  });
});

describe("Copilot: Umschreiben", () => {
  it("formuliert den markierten Text um – über das Gateway, mit eigenem Zweck in der Kostenübersicht", async () => {
    await configureAi(f.adminCtx, fake, { autoAnalysis: false, embeddings: false });
    const t = await ticket(f.orgA.id, "Drucker", "Der Drucker druckt nicht.");
    const rewrite = (mode: string, text: string) => callRoute(rewriteRoute, f.agent, { method: "POST", params: { id: String(t.number) }, body: { text, mode } });
    let res = await rewrite("ENGLISH", "Bitte starten Sie den Drucker neu.");
    expect(res.status, res.text).toBe(200);
    expect(res.json).toEqual({ text: "[EN] Bitte starten Sie den Drucker neu." });
    res = await rewrite("SHORTER", "Erster Satz. Zweiter Satz.");
    expect(res.json).toEqual({ text: "Erster Satz." });
    expect(String(llmRequests()[0]!.body.system)).toContain("ins Englische");
    expect(promptBlock<{ text: string }>(String((llmRequests()[0]!.body.messages as { content: string }[])[0]!.content), "text")).toEqual({ text: "Bitte starten Sie den Drucker neu." });
    expect(await prisma.aiCall.count({ where: { purpose: "COPILOT_REWRITE", ticketId: t.id } })).toBe(2);
    expect((await rewrite("LAUTER", "x")).status).toBe(400);
    expect((await rewrite("SHORTER", "")).status).toBe(400);
  });
});

describe("Antwortentwürfe vorab", () => {
  it("ausgeschaltet: kein Aufruf; eingeschaltet: genau ein Entwurf je Kundennachricht, bereit beim Öffnen, nach Verwendung ohne Text", async () => {
    const s = await scenario();
    const commentsBefore = await prisma.comment.count({ where: { ticketId: s.current.id } });
    expect(await processPreparedDrafts()).toEqual({});
    expect(llmRequests()).toHaveLength(0);

    await updateAiSettings(f.adminCtx, aiSettingsSchema.parse({ prepareDrafts: true }));
    expect(await processPreparedDrafts()).toMatchObject({ prepared: 1 });
    expect(llmRequests()).toHaveLength(1);
    expect(sentText(fake)).not.toContain("STRENGGEHEIM");
    // Zweiter Lauf: dieselbe Nachricht nicht erneut.
    expect(await processPreparedDrafts()).toEqual({});
    expect(llmRequests()).toHaveLength(1);

    const ready = await getPreparedDraft(f.agentCtx, String(s.current.number));
    expect(ready?.draftHtml).toContain("Guten Tag");
    // Nichts wurde gesendet oder als Nachricht gespeichert.
    expect(await prisma.comment.count({ where: { ticketId: s.current.id } })).toBe(commentsBefore);
    expect(await prisma.mailMessage.count({ where: { direction: "OUTBOUND" } })).toBe(0);

    await consumePreparedDraft(f.agentCtx, String(s.current.number), ready!.id, "inserted");
    expect(await getPreparedDraft(f.agentCtx, String(s.current.number))).toBeNull();
    expect((await prisma.aiDraft.findUniqueOrThrow({ where: { id: ready!.id } })).draftHtml).toBeNull();

    // Antwortet der Mitarbeiter, gibt es keinen Vorab-Entwurf mehr; die nächste Kundennachricht bekommt einen neuen.
    await addComment(f.adminCtx, String(s.current.number), { kind: "PUBLIC_REPLY", bodyHtml: html("Wir prüfen das."), attachmentIds: [] });
    expect(await processPreparedDrafts()).toEqual({});
    await addComment(f.adminCtx, String(s.current.number), { kind: "CUSTOMER_MESSAGE", bodyHtml: html("Immer noch gesperrt."), attachmentIds: [] });
    expect(await processPreparedDrafts()).toMatchObject({ prepared: 1 });
  });

  it("KI für den Kunden ausgeschlossen: kein Aufruf, nur ein Vermerk", async () => {
    const s = await scenario();
    await updateAiSettings(f.adminCtx, aiSettingsSchema.parse({ prepareDrafts: true }));
    await prisma.organization.update({ where: { id: f.orgA.id }, data: { aiProcessing: "DISABLED" } });
    expect(await processPreparedDrafts()).toMatchObject({ blocked: 1 });
    expect(llmRequests()).toHaveLength(0);
    expect(await getPreparedDraft(f.agentCtx, String(s.current.number))).toBeNull();
  });
});
