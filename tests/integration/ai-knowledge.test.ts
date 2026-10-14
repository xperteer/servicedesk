import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as knowledgeListRoute, POST as knowledgeCreateRoute } from "@/app/api/v1/knowledge/route";
import { DELETE as knowledgeDeleteRoute, GET as knowledgeGetRoute, PATCH as knowledgePatchRoute } from "@/app/api/v1/knowledge/[id]/route";
import { GET as similarRoute } from "@/app/api/v1/tickets/[id]/similar/route";
import { GET as searchRoute } from "@/app/api/v1/search/route";
import { prisma } from "@/lib/db";
import { reindexEmbeddings, setOrganizationAiPolicy, updateAiSettings } from "@/modules/ai/admin";
import { processPendingAnalyses, requestAnalysis } from "@/modules/ai/analysis";
import { embeddingIndexStats, processEmbeddingQueue } from "@/modules/ai/indexing";
import { aiSettingsSchema } from "@/modules/ai/schemas";
import { createSession, SESSION_COOKIE } from "@/modules/auth/session";
import { createKnowledgeDraftFromTicket } from "@/modules/knowledge/draft";
import { createKnowledgeSchema } from "@/modules/knowledge/schemas";
import { createKnowledgeArticle, getKnowledgeArticle } from "@/modules/knowledge/service";
import { globalSearch } from "@/modules/search/service";
import { similarForTicket } from "@/modules/search/similar";
import { addComment, createTicket, updateTicket } from "@/modules/tickets/service";
import { promptBlock, type FakeAi } from "../support/fake-ai";
import { configureAi, embeddingOf, sentText, startFakeAi, stopFakeAi } from "./ai-helpers";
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
});

async function request<P extends Record<string, string>>(route: (req: NextRequest, ctx: { params: Promise<P> }) => Promise<Response>, user: { id: string }, options: { method?: string; body?: unknown; params?: P; url?: string } = {}) {
  const { token } = await createSession({ userId: user.id, authMethod: "DEV" });
  const req = new NextRequest(options.url ?? "http://localhost:3000/api/v1/knowledge", {
    method: options.method ?? "GET",
    headers: { cookie: `${SESSION_COOKIE}=${token}`, ...(options.body !== undefined ? { "content-type": "application/json", origin: "http://localhost:3000" } : {}) },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const res = await route(req, { params: Promise.resolve(options.params ?? ({} as P)) });
  const text = await res.text();
  return { status: res.status, text, json: text ? (JSON.parse(text) as Record<string, unknown>) : null };
}

async function ticket(organizationId: string, subject: string, text: string, status?: "SOLVED") {
  const t = await createTicket(f.adminCtx, { subject, descriptionHtml: html(text), organizationId, priority: "NORMAL", channel: "MANUAL", tags: [] });
  if (status) await updateTicket(f.adminCtx, String(t.number), { status });
  return t;
}

async function article(input: { title: string; body: string; organizationId?: string | null; status?: "DRAFT" | "RELEASED" | "OUTDATED" }) {
  return createKnowledgeArticle(f.adminCtx, createKnowledgeSchema.parse({ title: input.title, bodyHtml: html(input.body), organizationId: input.organizationId ?? null, status: input.status ?? "RELEASED" }));
}

describe("Embeddings im Suchindex", () => {
  it("bettet Tickets und Wissensartikel ein, überspringt Unverändertes und Kunden mit ausgeschalteter KI", async () => {
    await configureAi(f.adminCtx, fake, { autoAnalysis: false });
    await prisma.organization.update({ where: { id: f.orgB.id }, data: { aiProcessing: "DISABLED" } });
    const a1 = await ticket(f.orgA.id, "Drucker druckt nicht", "Der Drucker im Lager druckt keine Etiketten.");
    const a2 = await ticket(f.orgA.id, "VPN bricht ab", "Die VPN-Verbindung bricht nach fünf Minuten ab.");
    const b1 = await ticket(f.orgB.id, "Geheimprojekt Beta", "Interne Beta-Angelegenheit mit Etiketten.");
    const kb = await article({ title: "Etikettendrucker einrichten", body: "So richten Sie den Etikettendrucker ein." });

    const first = await processEmbeddingQueue();
    expect(first).toMatchObject({ embedded: 3, excluded: 1, failed: 0 });
    expect(await embeddingOf("TICKET", a1.id)).toBe(true);
    expect(await embeddingOf("KNOWLEDGE_ARTICLE", kb.id)).toBe(true);
    expect(await embeddingOf("TICKET", b1.id)).toBe(false);
    expect(sentText(fake)).not.toContain("Beta");
    // Je Kunde ein Aufruf (Kosten lassen sich zuordnen); allgemeine Artikel ohne Kunde.
    const calls = await prisma.aiCall.findMany({ where: { purpose: "EMBEDDING_INDEX" }, orderBy: { organizationId: "asc" } });
    expect(calls.map((c) => c.organizationId)).toEqual([f.orgA.id, null]);

    // Zweiter Lauf: nichts zu tun.
    fake.reset();
    expect(await processEmbeddingQueue()).toMatchObject({ embedded: 0, calls: 0 });
    expect(fake.count()).toBe(0);

    // Interne Notiz: kein neues Embedding (sie wird nie übermittelt); öffentliche Antwort: neu berechnet.
    await addComment(f.adminCtx, String(a2.number), { kind: "INTERNAL_NOTE", bodyHtml: html("Kennwort des Routers: xyz"), attachmentIds: [] });
    expect(await processEmbeddingQueue()).toMatchObject({ embedded: 0, calls: 0 });
    await addComment(f.adminCtx, String(a2.number), { kind: "PUBLIC_REPLY", bodyHtml: html("Bitte Firmware aktualisieren."), attachmentIds: [] });
    expect(await processEmbeddingQueue()).toMatchObject({ embedded: 1, calls: 1 });
    expect(sentText(fake)).toContain("Firmware aktualisieren");
    expect(sentText(fake)).not.toContain("Kennwort des Routers");

    const stats = await embeddingIndexStats();
    expect(stats).toMatchObject({ documents: 4, embedded: 3, pending: 0, excluded: 1 });
  });

  it("die Datenbank verhindert Embeddings für Kunden mit ausgeschalteter KI; Umschalten entfernt bzw. merkt vor", async () => {
    await configureAi(f.adminCtx, fake, { autoAnalysis: false });
    const b1 = await ticket(f.orgB.id, "Beta Störung", "Etwas geht nicht.");
    await processEmbeddingQueue();
    expect(await embeddingOf("TICKET", b1.id)).toBe(true);

    await setOrganizationAiPolicy(f.adminCtx, f.orgB.id, { aiProcessing: "DISABLED" });
    expect(await embeddingOf("TICKET", b1.id)).toBe(false);
    const vector = `[${new Array(1536).fill(0.01).join(",")}]`;
    await expect(prisma.$executeRawUnsafe(`UPDATE "SearchDocument" SET "embedding" = '${vector}'::vector WHERE "sourceId" = $1`, b1.id)).rejects.toThrow(/KI-Verarbeitung ausgeschaltet/);

    fake.reset();
    await setOrganizationAiPolicy(f.adminCtx, f.orgB.id, { aiProcessing: "ALLOWED" });
    expect(await processEmbeddingQueue()).toMatchObject({ embedded: 1 });
    expect(await embeddingOf("TICKET", b1.id)).toBe(true);
  });

  it("„Index neu aufbauen“ und Wechsel des Deployments berechnen alles neu; Budget erreicht: Pause", async () => {
    await configureAi(f.adminCtx, fake, { autoAnalysis: false });
    await ticket(f.orgA.id, "Erstes Ticket", "Inhalt eins.");
    await ticket(f.orgA.id, "Zweites Ticket", "Inhalt zwei.");
    await processEmbeddingQueue();
    const result = await reindexEmbeddings(f.adminCtx);
    expect(result.marked).toBe(2);
    expect(result.index.pending).toBe(2);
    // Budget erreicht: der Job ruht, die Einträge bleiben vorgemerkt.
    await updateAiSettings(f.adminCtx, aiSettingsSchema.parse({ monthlyBudgetCents: 1 }));
    await prisma.aiCall.updateMany({ data: { costMicros: 50_000, currency: "EUR" } });
    fake.reset();
    expect(await processEmbeddingQueue()).toMatchObject({ embedded: 0, skipped: "budget" });
    expect(fake.count()).toBe(0);
    await updateAiSettings(f.adminCtx, aiSettingsSchema.parse({ monthlyBudgetCents: null, embeddingDeployment: "anderes-deployment" }));
    expect((await embeddingIndexStats()).embedded).toBe(0);
    expect(await processEmbeddingQueue()).toMatchObject({ embedded: 2 });
    expect(fake.requests.every((r) => r.path.startsWith("/openai/deployments/anderes-deployment/"))).toBe(true);
  });
});

describe("Hybride Suche: Berechtigungen und Kundentrennung", () => {
  async function scenario() {
    await configureAi(f.adminCtx, fake, { autoAnalysis: false });
    const current = await ticket(f.orgA.id, "Etikettendrucker im Lager druckt nicht", "Seit dem Update druckt der Etikettendrucker im Lager nicht mehr.");
    const solvedA = await ticket(f.orgA.id, "Lager: Etikettendrucker ohne Ausdruck", "Etikettendrucker im Lager druckt nach Update nicht mehr.", "SOLVED");
    await addComment(f.adminCtx, String(solvedA.number), { kind: "PUBLIC_REPLY", bodyHtml: html("Lösung: Druckertreiber Version 5 installiert."), attachmentIds: [] });
    const solvedB = await ticket(f.orgB.id, "Etikettendrucker im Lager druckt nicht mehr", "BETA-VERTRAULICH: Etikettendrucker im Lager druckt nach Update nicht.", "SOLVED");
    const globalKb = await article({ title: "Etikettendrucker nach Update", body: "Nach einem Update den Etikettendrucker-Treiber neu installieren." });
    const kbB = await article({ title: "Etikettendrucker bei Beta", body: "Beta-spezifisch: Etikettendrucker im Lager.", organizationId: f.orgB.id });
    const draft = await article({ title: "Etikettendrucker Entwurf", body: "Etikettendrucker – noch nicht geprüft.", status: "DRAFT" });
    await processEmbeddingQueue();
    fake.reset();
    return { current, solvedA, solvedB, globalKb, kbB, draft };
  }

  it("„Ähnliche Tickets & Wissen“: Kunden außerhalb des Kundenumfangs erscheinen nie; nur freigegebene Artikel", async () => {
    const s = await scenario();
    const forAdmin = await similarForTicket(f.adminCtx, String(s.current.number));
    expect(forAdmin.semantic).toBe(true);
    const adminKeys = forAdmin.items.map((i) => `${i.kind}:${i.id}`);
    expect(adminKeys).toEqual(expect.arrayContaining([`ticket:${s.solvedA.id}`, `ticket:${s.solvedB.id}`, `article:${s.globalKb.id}`, `article:${s.kbB.id}`]));
    expect(adminKeys).not.toContain(`article:${s.draft.id}`);
    expect(adminKeys).not.toContain(`ticket:${s.current.id}`);
    expect(forAdmin.items.find((i) => i.id === s.solvedB.id)).toMatchObject({ sameCustomer: false, organizationName: "Beta Logistik AG" });

    const res = await request(similarRoute, f.restricted, { params: { id: String(s.current.number) }, url: "http://localhost:3000/api/v1/tickets/x/similar" });
    expect(res.status).toBe(200);
    expect(res.text).not.toContain(s.solvedB.id);
    expect(res.text).not.toContain(s.kbB.id);
    expect(res.text).not.toContain("BETA-VERTRAULICH");
    expect(res.text).toContain(s.solvedA.id);
    expect(res.text).toContain(s.globalKb.id);
    // Fremde Tickets: 404. Ein Seitenaufruf ruft nie einen KI-Anbieter auf.
    expect((await request(similarRoute, f.restricted, { params: { id: String(s.solvedB.number) } })).status).toBe(404);
    expect(fake.count()).toBe(0);
  });

  it("Ticket-Analyse: als Kontext nur gelöste Tickets DESSELBEN Kunden und freigegebene Artikel – mit Quellenangabe", async () => {
    const s = await scenario();
    await requestAnalysis(f.adminCtx, String(s.current.number));
    await processPendingAnalyses();
    const analysis = await prisma.ticketAnalysis.findFirstOrThrow({ where: { ticketId: s.current.id } });
    expect(analysis.status).toBe("SUCCEEDED");
    const sources = analysis.sources as { ref: string; id: string; kind: string }[];
    expect(sources.map((x) => x.id)).toEqual(expect.arrayContaining([s.solvedA.id, s.globalKb.id]));
    expect(sources.map((x) => x.id)).not.toContain(s.solvedB.id);
    expect(sources.map((x) => x.id)).not.toContain(s.kbB.id);
    expect(sources.map((x) => x.id)).not.toContain(s.draft.id);
    const sent = sentText(fake);
    expect(sent).not.toContain("BETA-VERTRAULICH");
    expect(sent).not.toContain("Beta-spezifisch");
    const prompt = String((fake.requests.find((r) => r.kind === "anthropic")!.body.messages as { content: string }[])[0]!.content);
    const kontext = promptBlock<{ ref: string; text: string }[]>(prompt, "kontext")!;
    expect(kontext.find((k) => k.ref === `T${s.solvedA.number}`)!.text).toContain("Druckertreiber Version 5");
    // Der Hinweis der Analyse verweist auf eine der angebotenen Quellen.
    expect((analysis.result as { possibleCauses: { sourceRefs: string[] }[] }).possibleCauses[0]!.sourceRefs[0]).toMatch(/^[TA]\d+$/);
  });

  it("globale Suche: Wissensartikel per Volltext, auf Wunsch semantisch – beides im Kundenumfang", async () => {
    const s = await scenario();
    const plainSearch = await globalSearch(f.restrictedCtx, "Etikettendrucker");
    expect(plainSearch.semantic).toEqual({ requested: false, used: false, reason: null });
    expect(plainSearch.articles.map((a) => a.id)).toEqual(expect.arrayContaining([s.globalKb.id, s.draft.id]));
    expect(plainSearch.articles.map((a) => a.id)).not.toContain(s.kbB.id);
    expect(plainSearch.tickets.map((t) => t.id)).not.toContain(s.solvedB.id);
    expect(fake.count()).toBe(0);

    const res = await request(searchRoute, f.restricted, { url: "http://localhost:3000/api/v1/search?q=Lager%20Drucker%20Update&semantic=1" });
    const semantic = res.json as unknown as Awaited<ReturnType<typeof globalSearch>>;
    expect(semantic.semantic).toEqual({ requested: true, used: true, reason: null });
    expect(semantic.tickets.map((t) => t.id)).toContain(s.solvedA.id);
    expect(res.text).not.toContain(s.solvedB.id);
    expect(res.text).not.toContain(s.kbB.id);
    const call = await prisma.aiCall.findFirstOrThrow({ where: { purpose: "EMBEDDING_QUERY" } });
    expect(call).toMatchObject({ organizationId: null, userId: f.restricted.id });

    await updateAiSettings(f.adminCtx, aiSettingsSchema.parse({ enabled: false }));
    const off = await globalSearch(f.adminCtx, "Lager Drucker", { semantic: true });
    expect(off.semantic).toMatchObject({ requested: true, used: false, reason: expect.stringContaining("ausgeschaltet") });
    expect(off.tickets.length).toBeGreaterThan(0);
  });
});

describe("Wissensartikel", () => {
  it("anlegen, ändern, freigeben, löschen – protokolliert und im Suchindex", async () => {
    const created = await request(knowledgeCreateRoute, f.agent, { method: "POST", body: { title: "VPN-Abbrüche beheben", bodyHtml: "<p>MTU auf 1400 setzen.</p><script>alert(1)</script>", tags: ["VPN", "netz"] } });
    expect(created.status).toBe(200);
    const { id, number } = created.json as { id: string; number: number };
    const view = await getKnowledgeArticle(f.agentCtx, id);
    expect(view).toMatchObject({ status: "DRAFT", organization: null, tags: ["vpn", "netz"], author: { name: "Ben Agent" }, canEdit: true });
    expect(view.bodyHtml).not.toContain("script");

    const patched = await request(knowledgePatchRoute, f.agent, { method: "PATCH", params: { id: String(number) }, body: { status: "RELEASED", bodyHtml: "<p>MTU auf 1400 setzen und neu verbinden.</p>" } });
    expect(patched.json).toMatchObject({ changed: ["status", "bodyHtml"] });
    expect((await getKnowledgeArticle(f.agentCtx, id)).releasedAt).not.toBeNull();

    const list = await request(knowledgeListRoute, f.agent, { url: "http://localhost:3000/api/v1/knowledge?q=MTU" });
    expect((list.json as { items: { id: string }[] }).items.map((i) => i.id)).toEqual([id]);
    const audits = await prisma.auditLog.findMany({ where: { entityId: id }, orderBy: { at: "asc" } });
    expect(audits.map((a) => a.action)).toEqual(["knowledge.create", "knowledge.update"]);
    expect(audits[1]!.changes).toEqual({ status: { from: "DRAFT", to: "RELEASED" } });

    expect((await request(knowledgeDeleteRoute, f.agent, { method: "DELETE", params: { id } })).status).toBe(204);
    expect(await prisma.searchDocument.count({ where: { sourceType: "KNOWLEDGE_ARTICLE" } })).toBe(0);
  });

  it("Kundentrennung: kundenbezogene Artikel nur im Kundenumfang; allgemeine nur von Benutzern mit vollem Umfang", async () => {
    const forB = await article({ title: "Nur Beta", body: "Beta-Wissen", organizationId: f.orgB.id });
    const global = await article({ title: "Für alle", body: "Allgemeines Wissen" });
    expect((await request(knowledgeGetRoute, f.restricted, { params: { id: forB.id } })).status).toBe(404);
    const list = await request(knowledgeListRoute, f.restricted);
    expect((list.json as { items: { id: string }[] }).items.map((i) => i.id)).toEqual([global.id]);
    expect((await request(knowledgeCreateRoute, f.restricted, { method: "POST", body: { title: "Allgemein?", bodyHtml: "<p>x</p>" } })).status).toBe(403);
    expect((await request(knowledgeCreateRoute, f.restricted, { method: "POST", body: { title: "Für Alpha", bodyHtml: "<p>x</p>", organizationId: f.orgB.id } })).status).toBe(404);
    expect((await request(knowledgeCreateRoute, f.restricted, { method: "POST", body: { title: "Für Alpha", bodyHtml: "<p>x</p>", organizationId: f.orgA.id } })).status).toBe(200);
    expect((await request(knowledgePatchRoute, f.restricted, { method: "PATCH", params: { id: global.id }, body: { title: "Geändert" } })).status).toBe(403);
  });

  it("Entwurf mit KI aus einem Ticket: nur Entwurf, für den Kunden des Tickets, ohne interne Notizen", async () => {
    await configureAi(f.adminCtx, fake, { autoAnalysis: false });
    const t = await ticket(f.orgA.id, "Outlook startet nicht", "Outlook bleibt beim Profil laden hängen.");
    await addComment(f.adminCtx, String(t.number), { kind: "INTERNAL_NOTE", bodyHtml: html("Admin-Kennwort: SUPERGEHEIM"), attachmentIds: [] });
    await addComment(f.adminCtx, String(t.number), { kind: "PUBLIC_REPLY", bodyHtml: html("Neues Profil angelegt, jetzt geht es."), attachmentIds: [] });
    const created = await createKnowledgeDraftFromTicket(f.agentCtx, String(t.number));
    const view = await getKnowledgeArticle(f.agentCtx, created.id);
    expect(view).toMatchObject({ status: "DRAFT", aiGenerated: true, organization: { id: f.orgA.id }, sourceTicket: { number: t.number }, title: "Lösung: Outlook startet nicht" });
    expect(view.bodyHtml).toContain("<h2>Lösung</h2>");
    expect(sentText(fake)).not.toContain("SUPERGEHEIM");
    expect(sentText(fake)).toContain("Neues Profil angelegt");
    expect(await prisma.aiCall.findFirst({ where: { purpose: "KNOWLEDGE_DRAFT" } })).toMatchObject({ ticketId: t.id, userId: f.agent.id });
    expect(await prisma.auditLog.findFirst({ where: { action: "knowledge.create" } })).toMatchObject({ metadata: expect.objectContaining({ source: "ai_draft" }) });
  });
});
