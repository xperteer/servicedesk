import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as callbackRoute } from "@/app/api/portal/auth/callback/route";
import { POST as devLoginRoute } from "@/app/api/portal/auth/dev-login/route";
import { POST as logoutRoute } from "@/app/api/portal/auth/logout/route";
import { GET as attachmentRoute } from "@/app/api/portal/attachments/[id]/route";
import { GET as knowledgeDetailRoute } from "@/app/api/portal/knowledge/[number]/route";
import { GET as knowledgeRoute } from "@/app/api/portal/knowledge/route";
import { GET as meRoute } from "@/app/api/portal/me/route";
import { POST as replyRoute } from "@/app/api/portal/tickets/[number]/replies/route";
import { GET as ticketRoute } from "@/app/api/portal/tickets/[number]/route";
import { POST as solveRoute } from "@/app/api/portal/tickets/[number]/solve/route";
import { GET as listRoute, POST as createRoute } from "@/app/api/portal/tickets/route";
import { GET as staffTicketRoute } from "@/app/api/v1/tickets/[id]/route";
import { prisma } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { PORTAL_SESSION_COOKIE } from "@/lib/portal-host";
import { createSession, SESSION_COOKIE } from "@/modules/auth/session";
import { createKnowledgeArticle } from "@/modules/knowledge/service";
import { updateContact } from "@/modules/organizations/service";
import type * as EntraModule from "@/modules/portal/entra";
import { completePortalLogin, PortalLoginDenied, type PortalProfile } from "@/modules/portal/entra";
import { resolvePortalContact } from "@/modules/portal/login";
import { portalLoginLimiter, resetPortalRates } from "@/modules/portal/rate-limits";
import { createPortalSession, MAX_SESSIONS_PER_CONTACT, resolvePortalSession } from "@/modules/portal/session";
import { addComment, createTicket, getTimeline, mergeTickets, updateTicket } from "@/modules/tickets/service";
import { createCommentSchema } from "@/modules/tickets/schemas";
import { deleteTicket } from "@/modules/tickets/trash";
import { html, seedFixtures, type Fixtures } from "./helpers";
import { PNG, publicReply, ticketInput } from "./mail-helpers";

vi.mock("@/modules/portal/entra", async (importOriginal) => {
  const actual = await importOriginal<typeof EntraModule>();
  return { ...actual, completePortalLogin: vi.fn() };
});

const ORIGIN = "http://localhost:3000";
const TID = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";
const OID_A = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";
const OID_OTHER = "6ba7b811-9dad-11d1-80b4-00c04fd430c8";
const profileA = (extra: Partial<PortalProfile> = {}): PortalProfile => ({ tenantId: TID, objectId: OID_A, email: "anna@alpha.example", name: "Anna Albrecht", ...extra });

let f: Fixtures;

type Init = { method?: string; token?: string; staffToken?: string; body?: unknown; form?: FormData; origin?: string | null; host?: string; cookie?: string };
function request(path: string, init: Init = {}) {
  const cookies = [init.token ? `${PORTAL_SESSION_COOKIE}=${init.token}` : null, init.staffToken ? `${SESSION_COOKIE}=${init.staffToken}` : null, init.cookie ?? null].filter(Boolean).join("; ");
  const method = init.method ?? "GET";
  const origin = init.origin === undefined ? (method === "GET" ? null : ORIGIN) : init.origin;
  return new NextRequest(`http://${init.host ?? "localhost:3000"}${path}`, {
    method,
    headers: {
      host: init.host ?? "localhost:3000",
      ...(cookies ? { cookie: cookies } : {}),
      ...(origin ? { origin } : {}),
      ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: init.form ?? (init.body !== undefined ? JSON.stringify(init.body) : undefined),
  });
}
const params = <P extends Record<string, string>>(p: P) => ({ params: Promise.resolve(p) });
const json = async <T = Record<string, unknown>>(res: Response) => (await res.json()) as T;

async function enablePortal(contactId: string, seesAll = false) {
  await prisma.contact.update({ where: { id: contactId }, data: { portalAccess: true, portalSeesAllCompanyTickets: seesAll } });
}
async function portalLogin(contactId: string) {
  return (await createPortalSession({ contactId, authMethod: "DEV" })).token;
}
function form(fields: Record<string, string>, files: { name: string; data: Buffer; type?: string }[] = []) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  for (const file of files) fd.append("files", new Blob([new Uint8Array(file.data)], { type: file.type ?? "application/octet-stream" }), file.name);
  return fd;
}

beforeEach(async () => {
  f = await seedFixtures();
  portalLoginLimiter.reset();
  resetPortalRates();
  vi.mocked(completePortalLogin).mockReset();
});

afterEach(() => {
  delete process.env.PORTAL_HOSTNAME;
  resetEnvCache();
});

describe("Kundenportal: Anmeldung und Zuordnung", () => {
  it("lehnt Adressen ohne Ansprechpartner, ohne Freischaltung oder bei deaktiviertem Kunden ab", async () => {
    const reason = async (p: PortalProfile) => {
      try {
        await resolvePortalContact(p);
      } catch (err) {
        expect(err).toBeInstanceOf(PortalLoginDenied);
        return (err as PortalLoginDenied).reason;
      }
      return "ok";
    };
    expect(await reason(profileA({ email: "unbekannt@alpha.example" }))).toBe("no_contact");
    expect(await reason(profileA())).toBe("not_enabled");
    await enablePortal(f.contactA.id);
    await prisma.organization.update({ where: { id: f.orgA.id }, data: { isActive: false } });
    expect(await reason(profileA())).toBe("inactive");
    await prisma.organization.update({ where: { id: f.orgA.id }, data: { isActive: true } });
    // Dieselbe Adresse bei einem zweiten Kunden mit Portalzugang: nicht eindeutig.
    await prisma.contact.create({ data: { organizationId: f.orgB.id, lastName: "Albrecht", email: "ANNA@alpha.example", portalAccess: true } });
    expect(await reason(profileA())).toBe("ambiguous");
    expect(await prisma.contact.count({ where: { portalEntraObjectId: { not: null } } })).toBe(0);
  });

  it("bindet beim ersten Login Mandant und Objekt-ID und verlangt danach dasselbe Konto", async () => {
    await enablePortal(f.contactA.id);
    const contact = await resolvePortalContact(profileA({ email: "anna@alpha.example" }));
    expect(contact).toMatchObject({ id: f.contactA.id, organizationId: f.orgA.id, organizationName: "Alpha Maschinenbau GmbH", seesAllCompanyTickets: false });
    expect(await prisma.contact.findUniqueOrThrow({ where: { id: f.contactA.id } })).toMatchObject({ portalEntraTenantId: TID, portalEntraObjectId: OID_A });
    expect(await prisma.auditLog.findFirst({ where: { action: "contact.portal_link" } })).toMatchObject({ actorType: "CONTACT", actorContactId: f.contactA.id, actorUserId: null });

    // Später: dasselbe Konto ja – eine wiederverwendete Adresse an einem anderen Konto (auch anderer Mandant) nein.
    expect((await resolvePortalContact(profileA())).id).toBe(f.contactA.id);
    await expect(resolvePortalContact(profileA({ objectId: OID_OTHER }))).rejects.toMatchObject({ reason: "linked_elsewhere" });
    await expect(resolvePortalContact(profileA({ tenantId: "11111111-2222-4333-8444-555555555555" }))).rejects.toMatchObject({ reason: "linked_elsewhere" });
    // Das gebundene Konto meldet plötzlich eine andere Adresse: kein Zugang.
    await expect(resolvePortalContact(profileA({ email: "neu@alpha.example" }))).rejects.toMatchObject({ reason: "no_contact" });
  });

  it("hebt die Bindung auf, wenn ein Mitarbeiter die Adresse ändert, und beendet Sitzungen bei entzogenem Zugang", async () => {
    await enablePortal(f.contactA.id);
    await resolvePortalContact(profileA());
    const token = await portalLogin(f.contactA.id);
    expect(await resolvePortalSession(token)).not.toBeNull();

    await updateContact(f.agentCtx, f.contactA.id, { email: "anna.neu@alpha.example" });
    const changed = await prisma.contact.findUniqueOrThrow({ where: { id: f.contactA.id } });
    expect(changed).toMatchObject({ portalEntraObjectId: null, portalEntraTenantId: null });
    expect(await resolvePortalSession(token)).toBeNull();
    expect((await resolvePortalContact(profileA({ email: "anna.neu@alpha.example", objectId: OID_OTHER }))).id).toBe(f.contactA.id);
    expect(await prisma.auditLog.findFirst({ where: { action: "contact.update", entityId: f.contactA.id }, orderBy: { at: "desc" } })).toMatchObject({ metadata: { portalUnlinked: true } });

    const second = await portalLogin(f.contactA.id);
    await updateContact(f.agentCtx, f.contactA.id, { portalAccess: false });
    expect(await resolvePortalSession(second)).toBeNull();
    await expect(updateContact(f.agentCtx, f.contactA.id, { portalAccess: true, email: null })).rejects.toThrow(/E-Mail-Adresse/);
  });

  it("Rücksprung von Microsoft: legt eine Portal-Sitzung an (nie eine der Mitarbeiter) und protokolliert Ablehnungen", async () => {
    await enablePortal(f.contactA.id);
    const flowCookie = `sd_portal_oidc=${encodeURIComponent(JSON.stringify({ state: "s", nonce: "n", codeVerifier: "v", returnTo: "/portal/tickets/1000" }))}`;
    expect((await callbackRoute(request("/api/portal/auth/callback?code=x&state=s"), params({}))).headers.get("location")).toBe(`${ORIGIN}/portal/anmelden?error=flow_expired`);

    vi.mocked(completePortalLogin).mockResolvedValueOnce(profileA());
    const ok = await callbackRoute(request("/api/portal/auth/callback?code=x&state=s", { cookie: flowCookie }), params({}));
    expect(ok.status).toBe(307);
    expect(ok.headers.get("location")).toBe(`${ORIGIN}/portal/tickets/1000`);
    const setCookie = ok.headers.get("set-cookie") ?? "";
    expect(setCookie).toMatch(/sd_portal=[A-Za-z0-9_-]{20,}/);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).not.toMatch(/sd_session=/);
    expect(await prisma.portalSession.count({ where: { contactId: f.contactA.id, authMethod: "ENTRA" } })).toBe(1);
    expect(await prisma.session.count()).toBe(0);
    expect(await prisma.auditLog.findFirst({ where: { action: "portal.login" } })).toMatchObject({ actorType: "CONTACT", actorContactId: f.contactA.id });

    vi.mocked(completePortalLogin).mockResolvedValueOnce(profileA({ objectId: OID_OTHER }));
    const denied = await callbackRoute(request("/api/portal/auth/callback?code=x&state=s", { cookie: flowCookie }), params({}));
    expect(denied.headers.get("location")).toBe(`${ORIGIN}/portal/anmelden?error=no_access`);
    expect(await prisma.auditLog.findFirst({ where: { action: "portal.login_denied" } })).toMatchObject({ metadata: { reason: "linked_elsewhere", email: "anna@alpha.example" } });

    const consent = await callbackRoute(request("/api/portal/auth/callback?error=consent_required&error_description=AADSTS65001%3A+consent", { cookie: flowCookie }), params({}));
    expect(consent.headers.get("location")).toBe(`${ORIGIN}/portal/anmelden?error=consent_required`);
  });

  it("begrenzt Anmeldeversuche je IP-Adresse", async () => {
    const attempt = () => devLoginRoute(request("/api/portal/auth/dev-login", { method: "POST", body: { email: "anna@alpha.example" } }), params({}));
    for (let i = 0; i < 30; i++) expect((await attempt()).status).toBe(403);
    const limited = await attempt();
    expect(limited.status).toBe(429);
    expect(await json(limited)).toMatchObject({ error: { code: "rate_limited" } });
  });

  it("Entwicklungs-Anmeldung durchläuft dieselbe Zuordnung; Abmelden beendet die Sitzung", async () => {
    expect((await devLoginRoute(request("/api/portal/auth/dev-login", { method: "POST", body: { email: "anna@alpha.example" } }), params({}))).status).toBe(403);
    await enablePortal(f.contactA.id);
    const res = await devLoginRoute(request("/api/portal/auth/dev-login", { method: "POST", body: { email: "Anna@Alpha.Example" } }), params({}));
    expect(res.status).toBe(200);
    const token = /sd_portal=([^;]+)/.exec(res.headers.get("set-cookie") ?? "")![1]!;
    expect(await json(await meRoute(request("/api/portal/me", { token }), params({})))).toEqual({ name: "Anna Albrecht", email: "anna@alpha.example", organizationName: "Alpha Maschinenbau GmbH", seesAllCompanyTickets: false });
    expect((await logoutRoute(request("/api/portal/auth/logout", { method: "POST", token }), params({}))).status).toBe(200);
    expect((await meRoute(request("/api/portal/me", { token }), params({}))).status).toBe(401);
  });
});

describe("Kundenportal: Sitzungen und Hosts sind getrennt", () => {
  it("nimmt Sitzungen der Mitarbeiter im Portal nicht an – und umgekehrt", async () => {
    await enablePortal(f.contactA.id);
    const staff = await createSession({ userId: f.admin.id, authMethod: "DEV" });
    const portal = await portalLogin(f.contactA.id);
    expect((await meRoute(request("/api/portal/me", { staffToken: staff.token }), params({}))).status).toBe(401);
    // Das Portal-Token im Cookie der Mitarbeiter (und umgekehrt) hilft nicht.
    expect((await meRoute(request("/api/portal/me", { cookie: `${PORTAL_SESSION_COOKIE}=${staff.token}` }), params({}))).status).toBe(401);
    const { number } = await createTicket(f.agentCtx, ticketInput(f));
    expect((await staffTicketRoute(request(`/api/v1/tickets/${number}`, { cookie: `${SESSION_COOKIE}=${portal}` }), params({ id: String(number) }))).status).toBe(401);
  });

  it("mit eigenem Host: Mitarbeiter-API dort 404, Portal-API auf dem Host des Arbeitsbereichs 404", async () => {
    process.env.PORTAL_HOSTNAME = "support.alpha.test";
    resetEnvCache();
    await enablePortal(f.contactA.id);
    const staff = await createSession({ userId: f.admin.id, authMethod: "DEV" });
    const portal = await portalLogin(f.contactA.id);
    const { number } = await createTicket(f.agentCtx, ticketInput(f));
    expect((await staffTicketRoute(request(`/api/v1/tickets/${number}`, { staffToken: staff.token, host: "support.alpha.test" }), params({ id: String(number) }))).status).toBe(404);
    expect((await staffTicketRoute(request(`/api/v1/tickets/${number}`, { staffToken: staff.token }), params({ id: String(number) }))).status).toBe(200);
    expect((await meRoute(request("/api/portal/me", { token: portal }), params({}))).status).toBe(404);
    expect((await meRoute(request("/api/portal/me", { token: portal, host: "support.alpha.test:3000" }), params({}))).status).toBe(200);
  });

  it("verlangt für schreibende Anfragen den Ursprung des Portals (CSRF)", async () => {
    await enablePortal(f.contactA.id);
    const token = await portalLogin(f.contactA.id);
    const { number } = await createTicket(f.agentCtx, ticketInput(f));
    expect((await solveRoute(request(`/api/portal/tickets/${number}/solve`, { method: "POST", token, origin: null }), params({ number: String(number) }))).status).toBe(403);
    expect((await solveRoute(request(`/api/portal/tickets/${number}/solve`, { method: "POST", token, origin: "https://boese.example" }), params({ number: String(number) }))).status).toBe(403);
    expect((await prisma.ticket.findUniqueOrThrow({ where: { number } })).status).toBe("NEW");
  });
});

describe("Kundenportal: Sichtbarkeit und Kundentrennung", () => {
  it("zeigt nur eigene Tickets – mit „alle Tickets der Firma“ die der Firma, nie die anderer Kunden oder im Papierkorb", async () => {
    await enablePortal(f.contactA.id);
    const colleague = await prisma.contact.create({ data: { organizationId: f.orgA.id, firstName: "Carl", lastName: "Kollege", email: "carl@alpha.example" } });
    const own = await createTicket(f.agentCtx, ticketInput(f, { subject: "Eigenes Ticket" }));
    const other = await createTicket(f.agentCtx, ticketInput(f, { subject: "Ticket des Kollegen", contactId: colleague.id }));
    const foreign = await createTicket(f.agentCtx, ticketInput(f, { subject: "Fremder Kunde", organizationId: f.orgB.id, contactId: f.contactB.id }));
    const trashed = await createTicket(f.agentCtx, ticketInput(f, { subject: "Im Papierkorb" }));
    await deleteTicket(f.agentCtx, String(trashed.number));

    let token = await portalLogin(f.contactA.id);
    const list = async (status = "all") => (await json<{ items: { number: number; subject: string }[] }>(await listRoute(request(`/api/portal/tickets?status=${status}`, { token }), params({})))).items.map((t) => t.subject);
    expect(await list()).toEqual(["Eigenes Ticket"]);
    for (const n of [other.number, foreign.number, trashed.number, 99999]) {
      expect((await ticketRoute(request(`/api/portal/tickets/${n}`, { token }), params({ number: String(n) }))).status, `#${n}`).toBe(404);
    }

    await enablePortal(f.contactA.id, true);
    token = await portalLogin(f.contactA.id);
    expect((await list()).sort()).toEqual(["Eigenes Ticket", "Ticket des Kollegen"]);
    expect((await ticketRoute(request(`/api/portal/tickets/${foreign.number}`, { token }), params({ number: String(foreign.number) }))).status).toBe(404);
    expect((await ticketRoute(request(`/api/portal/tickets/${own.number}`, { token }), params({ number: String(own.number) }))).status).toBe(200);
  });

  it("liefert nie interne Notizen, Weiterleitungen, Antworten Dritter, KI-Analysen, Zeiten oder interne Felder", async () => {
    await enablePortal(f.contactA.id);
    const { id, number } = await createTicket(f.agentCtx, ticketInput(f, { tags: ["geheim-tag"], assigneeId: f.agent.id, categoryId: f.category.id }));
    await addComment(f.agentCtx, id, publicReply("Öffentliche Antwort an Anna"));
    await addComment(f.agentCtx, id, createCommentSchema.parse({ kind: "INTERNAL_NOTE", bodyHtml: html("STRENG-INTERN Kennwort 1234") }));
    // Weiterleitung und Antwort eines Dritten direkt angelegt (der Versand ist hier nicht Gegenstand).
    await prisma.comment.create({ data: { ticketId: id, organizationId: f.orgA.id, visibility: "INTERNAL", authorType: "AGENT", authorUserId: f.agent.id, forward: "FORWARD", bodyHtml: "<p>WEITERGELEITET an SAP</p>", bodyText: "WEITERGELEITET an SAP" } });
    await prisma.comment.create({ data: { ticketId: id, organizationId: f.orgA.id, visibility: "INTERNAL", authorType: "THIRD_PARTY", forward: "FORWARD_REPLY", bodyHtml: "<p>ANTWORT-DRITTER</p>", bodyText: "ANTWORT-DRITTER" } });
    await prisma.ticketAnalysis.create({ data: { ticketId: id, organizationId: f.orgA.id, version: 1, status: "SUCCEEDED", trigger: "AUTO", result: { summary: "KI-ZUSAMMENFASSUNG" } } });
    await prisma.timeEntry.create({
      data: { ticketId: id, organizationId: f.orgA.id, userId: f.agent.id, serviceTypeId: f.support.id, workDate: new Date("2026-10-01"), durationMinutes: 30, billableMinutes: 30, billable: true, description: "ZEITBUCHUNG-TEXT", hourlyRateCents: 12000, amountCents: 6000 },
    });

    const token = await portalLogin(f.contactA.id);
    const res = await ticketRoute(request(`/api/portal/tickets/${number}`, { token }), params({ number: String(number) }));
    const text = await res.text();
    const detail = JSON.parse(text) as { messages: { from: string; authorName: string; own: boolean }[]; status: string };
    expect(detail.messages.map((m) => [m.from, m.authorName, m.own])).toEqual([
      ["customer", "Anna Albrecht", true],
      ["support", "Ben Agent", false],
    ]);
    expect(detail.status).toBe("in_progress");
    for (const secret of ["STRENG-INTERN", "WEITERGELEITET", "ANTWORT-DRITTER", "KI-ZUSAMMENFASSUNG", "ZEITBUCHUNG", "geheim-tag", "SAP Business One", "Wartungsvertrag", "assignee", "OPEN", "agent@test.local", "sla"]) {
      expect(text, secret).not.toContain(secret);
    }
  });

  it("verweist bei zusammengeführten Tickets auf das Zielticket", async () => {
    await enablePortal(f.contactA.id);
    const source = await createTicket(f.agentCtx, ticketInput(f, { subject: "Quelle" }));
    const target = await createTicket(f.agentCtx, ticketInput(f, { subject: "Ziel", contactId: null }));
    await mergeTickets(f.agentCtx, String(source.number), String(target.number));
    const token = await portalLogin(f.contactA.id);
    expect(await json(await ticketRoute(request(`/api/portal/tickets/${source.number}`, { token }), params({ number: String(source.number) })))).toEqual({ mergedInto: target.number });
    // Das Ziel enthält jetzt die Nachrichten des Ansprechpartners und ist für ihn sichtbar.
    expect((await ticketRoute(request(`/api/portal/tickets/${target.number}`, { token }), params({ number: String(target.number) }))).status).toBe(200);
  });

  it("liefert Anhänge nur öffentlicher Nachrichten sichtbarer Tickets", async () => {
    await enablePortal(f.contactA.id);
    const { id } = await createTicket(f.agentCtx, ticketInput(f));
    const note = await addComment(f.agentCtx, id, createCommentSchema.parse({ kind: "INTERNAL_NOTE", bodyHtml: html("intern") }));
    const reply = await addComment(f.agentCtx, id, publicReply("öffentlich"));
    const make = (commentId: string, name: string) =>
      prisma.attachment.create({ data: { organizationId: f.orgA.id, ticketId: id, commentId, fileName: name, mimeType: "image/png", sizeBytes: PNG.length, sha256: "x", storageKey: `${f.orgA.id}/${id}/${name}` } });
    const { storage } = await import("@/modules/attachments/storage");
    const visible = await make(reply.id, "sichtbar");
    const hidden = await make(note.id, "intern");
    await storage().put(visible.storageKey, PNG);
    await storage().put(hidden.storageKey, PNG);
    const token = await portalLogin(f.contactA.id);
    const ok = await attachmentRoute(request(`/api/portal/attachments/${visible.id}?inline=1`, { token }), params({ id: visible.id }));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("image/png");
    expect(ok.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect((await attachmentRoute(request(`/api/portal/attachments/${hidden.id}`, { token }), params({ id: hidden.id }))).status).toBe(404);
    const colleague = await prisma.contact.create({ data: { organizationId: f.orgA.id, lastName: "Kollege", email: "k@alpha.example", portalAccess: true } });
    const other = await portalLogin(colleague.id);
    expect((await attachmentRoute(request(`/api/portal/attachments/${visible.id}`, { token: other }), params({ id: visible.id }))).status).toBe(404);
  });

  it("zeigt nur freigegebene Wissensartikel – allgemeine und die der eigenen Firma", async () => {
    await enablePortal(f.contactA.id);
    const mk = (title: string, status: "DRAFT" | "RELEASED" | "OUTDATED", organizationId: string | null) => createKnowledgeArticle(f.adminCtx, { title, bodyHtml: html(`${title} Druckerwarteschlange`), status, organizationId, tags: [] });
    await mk("Allgemein freigegeben", "RELEASED", null);
    await mk("Alpha freigegeben", "RELEASED", f.orgA.id);
    await mk("Alpha Entwurf", "DRAFT", f.orgA.id);
    await mk("Alpha veraltet", "OUTDATED", f.orgA.id);
    const beta = await mk("Beta freigegeben", "RELEASED", f.orgB.id);
    const token = await portalLogin(f.contactA.id);
    const titles = async (q = "") => (await json<{ items: { title: string }[] }>(await knowledgeRoute(request(`/api/portal/knowledge?q=${encodeURIComponent(q)}`, { token }), params({})))).items.map((a) => a.title).sort();
    expect(await titles()).toEqual(["Allgemein freigegeben", "Alpha freigegeben"]);
    expect(await titles("Druckerwarteschlange")).toEqual(["Allgemein freigegeben", "Alpha freigegeben"]);
    const betaNumber = (await prisma.knowledgeArticle.findUniqueOrThrow({ where: { id: beta.id } })).number;
    expect((await knowledgeDetailRoute(request(`/api/portal/knowledge/${betaNumber}`, { token }), params({ number: String(betaNumber) }))).status).toBe(404);
  });
});

describe("Kundenportal: Tickets eröffnen, antworten, lösen", () => {
  it("eröffnet ein Ticket mit Anhang (Kanal Kundenportal) und benachrichtigt die Mitarbeiter", async () => {
    await enablePortal(f.contactA.id);
    const token = await portalLogin(f.contactA.id);
    const res = await createRoute(
      request("/api/portal/tickets", { method: "POST", token, form: form({ subject: "Druck bricht ab", description: "Seit heute früh <b>bricht</b> der Druck ab.\n\nFehler 4711", priority: "HIGH" }, [{ name: "fehler.png", data: PNG, type: "image/png" }]) }),
      params({}),
    );
    expect(res.status).toBe(201);
    const { number } = await json<{ number: number }>(res);
    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { number }, include: { comments: { include: { attachments: true } } } });
    expect(ticket).toMatchObject({ channel: "PORTAL", contactId: f.contactA.id, organizationId: f.orgA.id, priority: "NORMAL", requestedPriority: "HIGH", status: "NEW" });
    expect(ticket.comments[0]).toMatchObject({ authorType: "CONTACT", authorContactId: f.contactA.id, visibility: "PUBLIC" });
    expect(ticket.comments[0]!.bodyHtml).toBe("<p>Seit heute früh &lt;b&gt;bricht&lt;/b&gt; der Druck ab.</p><p>Fehler 4711</p>");
    expect(ticket.comments[0]!.attachments).toEqual([expect.objectContaining({ fileName: "fehler.png", mimeType: "image/png", uploadedById: null })]);
    expect(await prisma.auditLog.findFirst({ where: { action: "ticket.create", ticketId: ticket.id } })).toMatchObject({ actorType: "CONTACT", actorContactId: f.contactA.id, metadata: { channel: "PORTAL" } });
    expect(await prisma.notification.count({ where: { type: "TICKET_CREATED_BY_PORTAL", ticketId: ticket.id } })).toBe(3);
    expect(await prisma.outboxEvent.count({ where: { type: "ticket.created", aggregateId: ticket.id } })).toBe(1);

    const invalid = await createRoute(request("/api/portal/tickets", { method: "POST", token, form: form({ subject: "x", description: "" }) }), params({}));
    expect(invalid.status).toBe(400);
  });

  it("Antwort öffnet ein gelöstes Ticket wieder; „Problem gelöst“ setzt Gelöst; geschlossene Tickets nehmen nichts mehr an", async () => {
    await enablePortal(f.contactA.id);
    const { id, number } = await createTicket(f.agentCtx, ticketInput(f, { assigneeId: f.agent.id }));
    await updateTicket(f.agentCtx, id, { status: "SOLVED" });
    const token = await portalLogin(f.contactA.id);
    const reply = await replyRoute(request(`/api/portal/tickets/${number}/replies`, { method: "POST", token, form: form({ message: "Leider tritt es wieder auf." }) }), params({ number: String(number) }));
    expect(reply.status).toBe(201);
    expect(await prisma.ticket.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "OPEN" });
    expect(await prisma.notification.findMany({ where: { ticketId: id, type: "CUSTOMER_REPLY" }, select: { userId: true } })).toEqual([{ userId: f.agent.id }]);

    const solved = await solveRoute(request(`/api/portal/tickets/${number}/solve`, { method: "POST", token }), params({ number: String(number) }));
    expect(solved.status).toBe(200);
    expect(await prisma.ticket.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "SOLVED", assigneeId: f.agent.id });
    const event = (await getTimeline(f.agentCtx, id)).events.at(-1)!;
    expect(event).toMatchObject({ action: "ticket.update", actorType: "CONTACT", actorName: "Anna Albrecht (Kundenportal)", changes: { status: { from: "OPEN", to: "SOLVED" } }, metadata: { source: "portal" } });
    expect(await prisma.notification.count({ where: { ticketId: id, type: "TICKET_SOLVED_BY_CUSTOMER", userId: f.agent.id } })).toBe(1);
    expect((await solveRoute(request(`/api/portal/tickets/${number}/solve`, { method: "POST", token }), params({ number: String(number) }))).status).toBe(409);

    await updateTicket(f.agentCtx, id, { status: "CLOSED" });
    const closed = await replyRoute(request(`/api/portal/tickets/${number}/replies`, { method: "POST", token, form: form({ message: "Noch etwas" }) }), params({ number: String(number) }));
    expect(closed.status).toBe(409);
    expect(await json(closed)).toMatchObject({ error: { message: expect.stringMatching(/neues Ticket/) } });
  });

  it("nimmt keine Programme, Skripte oder Verknüpfungen an – nach Endung und nach Inhalt", async () => {
    await enablePortal(f.contactA.id);
    const token = await portalLogin(f.contactA.id);
    const create = (file: { name: string; data: Buffer }) => createRoute(request("/api/portal/tickets", { method: "POST", token, form: form({ subject: "Bitte prüfen", description: "Siehe Anhang" }, [file]) }), params({}));
    const byName = await create({ name: "rechnung.pdf.exe", data: Buffer.from("harmlos") });
    expect(byName.status).toBe(400);
    expect((await json<{ error: { message: string } }>(byName)).error.message).toContain(".exe");
    // Umbenannte .exe: Der Inhalt beginnt mit dem Kopf einer Windows-Programmdatei.
    const exe = Buffer.concat([Buffer.from("4d5a90000300000004000000ffff0000b800000000000000400000000000000000000000000000000000000000000000000000000000000000000000800000000e1fba0e00b409cd21b8014ccd21", "hex"), Buffer.alloc(200)]);
    expect((await create({ name: "protokoll.txt", data: exe })).status).toBe(400);
    expect((await create({ name: "skript.ps1", data: Buffer.from("Get-Process") })).status).toBe(400);
    expect(await prisma.ticket.count()).toBe(0);
    expect(await prisma.attachment.count()).toBe(0);
    // Erlaubt bleibt z. B. ein Protokoll – auch mit Punkten im Namen.
    expect((await create({ name: "angebot.firma.com.log", data: Buffer.from("Zeile 1") })).status).toBe(201);
  });

  it("bremst angemeldete Ansprechpartner: neue Tickets je Stunde, Abfragen und Schreiben insgesamt", async () => {
    await enablePortal(f.contactA.id);
    const token = await portalLogin(f.contactA.id);
    const create = () => createRoute(request("/api/portal/tickets", { method: "POST", token, form: form({ subject: "Noch ein Ticket", description: "Text" }) }), params({}));
    for (let i = 0; i < 10; i++) expect((await create()).status).toBe(201);
    const blocked = await create();
    expect(blocked.status).toBe(429);
    expect(await prisma.ticket.count()).toBe(10);
    // Ein anderer Ansprechpartner ist davon nicht betroffen.
    await enablePortal(f.contactB.id);
    const other = await portalLogin(f.contactB.id);
    expect((await createRoute(request("/api/portal/tickets", { method: "POST", token: other, form: form({ subject: "Eigenes Ticket", description: "Text" }) }), params({}))).status).toBe(201);
    // Lesen: 600 Abfragen in 5 Minuten, danach 429.
    let last = 200;
    for (let i = 0; i < 601 && last === 200; i++) last = (await meRoute(request("/api/portal/me", { token }), params({}))).status;
    expect(last).toBe(429);
  });

  it("höchstens fünf gleichzeitige Sitzungen je Ansprechpartner – die älteste endet", async () => {
    await enablePortal(f.contactA.id);
    const tokens: string[] = [];
    for (let i = 0; i <= MAX_SESSIONS_PER_CONTACT; i++) {
      tokens.push(await portalLogin(f.contactA.id));
      // Unterschiedliche Anlagezeit, damit „die älteste“ eindeutig ist.
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(await prisma.portalSession.count({ where: { contactId: f.contactA.id } })).toBe(MAX_SESSIONS_PER_CONTACT);
    expect(await resolvePortalSession(tokens[0]!)).toBeNull();
    expect(await resolvePortalSession(tokens.at(-1)!)).not.toBeNull();
  });

  it("Ansprechpartner haben keine Rechte des Arbeitsbereichs", async () => {
    await enablePortal(f.contactA.id);
    const { id } = await createTicket(f.agentCtx, ticketInput(f));
    const ctx = { actorType: "CONTACT" as const, user: null, contact: { id: f.contactA.id, organizationId: f.orgA.id, name: "Anna", email: "anna@alpha.example", seesAllCompanyTickets: true }, scope: { kind: "restricted" as const, organizationIds: [f.orgA.id] } };
    await expect(addComment(ctx, id, createCommentSchema.parse({ kind: "INTERNAL_NOTE", bodyHtml: html("x") }))).rejects.toThrow();
    await expect(updateTicket(ctx, id, { priority: "URGENT" })).rejects.toThrow();
    await expect(createTicket(ctx, ticketInput(f))).rejects.toThrow();
  });
});

describe("Kundenportal: Hinweis in ausgehenden E-Mails", () => {
  const MAIL = { MAIL_MAILBOX: "support@xperteer.example", MAIL_GRAPH_TENANT_ID: "t", MAIL_GRAPH_CLIENT_ID: "c", MAIL_GRAPH_CLIENT_SECRET: "s" };
  afterEach(() => {
    for (const key of Object.keys(MAIL)) delete process.env[key];
    resetEnvCache();
  });

  it("enthält den Link zum Ticket nur mit eigenem Host und für Empfänger mit Portalzugang", async () => {
    Object.assign(process.env, MAIL);
    resetEnvCache();
    const { id, number } = await createTicket(f.agentCtx, ticketInput(f));
    const body = async () => (await prisma.mailMessage.findFirstOrThrow({ where: { ticketId: id, direction: "OUTBOUND" }, orderBy: { createdAt: "desc" } })).bodyHtml;

    await addComment(f.agentCtx, id, publicReply("Ohne Portal", { to: ["anna@alpha.example"] }));
    expect(await body()).not.toContain("Kundenportal");

    process.env.PORTAL_HOSTNAME = "support.alpha.test";
    resetEnvCache();
    await addComment(f.agentCtx, id, publicReply("Portal, aber kein Zugang", { to: ["anna@alpha.example"] }));
    expect(await body()).not.toContain("Kundenportal");

    await enablePortal(f.contactA.id);
    await addComment(f.agentCtx, id, publicReply("Mit Portal", { to: ["anna@alpha.example"] }));
    expect(await body()).toContain(`<a href="http://support.alpha.test:3000/tickets/${number}"`);
  });
});
