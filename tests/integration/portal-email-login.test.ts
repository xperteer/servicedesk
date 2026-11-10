import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as requestRoute } from "@/app/api/portal/auth/email/request/route";
import { POST as verifyRoute } from "@/app/api/portal/auth/email/verify/route";
import { prisma } from "@/lib/db";
import { codeFailureLimiter, emailLoginIdle, emailLoginLimiter, issueLoginCode, redeemEmailLogin, requestEmailLogin } from "@/modules/portal/email-login";
import { portalLoginLimiter } from "@/modules/portal/rate-limits";
import { resolvePortalSession } from "@/modules/portal/session";
import type { FakeGraph } from "../support/fake-graph";
import { seedFixtures, type Fixtures } from "./helpers";
import { createMailbox, startFakeGraph, stopFakeGraph } from "./mail-helpers";

let graph: FakeGraph;
let f: Fixtures;

beforeAll(async () => {
  graph = await startFakeGraph();
});
afterAll(async () => {
  await stopFakeGraph(graph);
});
beforeEach(async () => {
  f = await seedFixtures();
  await createMailbox(graph);
  graph.directMails.length = 0;
  emailLoginLimiter.reset();
  codeFailureLimiter.reset();
  portalLoginLimiter.reset();
  await prisma.contact.update({ where: { id: f.contactA.id }, data: { portalAccess: true } });
});

async function call(route: (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>, body: unknown) {
  const req = new NextRequest("http://localhost:3000/api/portal/auth/email/x", { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000" }, body: JSON.stringify(body) });
  const res = await route(req, { params: Promise.resolve({}) });
  // Prüfung und Versand laufen nach der Antwort im Hintergrund – hier abwarten.
  await emailLoginIdle();
  const text = await res.text();
  return { status: res.status, json: text ? (JSON.parse(text) as Record<string, any>) : null, cookie: res.headers.get("set-cookie") }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** Link-Token und Code aus der zuletzt gesendeten E-Mail. */
function fromMail() {
  const mail = graph.directMails.at(-1)!;
  const token = /token=([A-Za-z0-9_-]+)/.exec(mail.bodyHtml)![1]!;
  const code = /letter-spacing:6px[^>]*>(\d{6})</.exec(mail.bodyHtml)![1]!;
  return { mail, token, code };
}

describe("Kundenportal: Anmeldung per E-Mail", () => {
  it("freigeschaltete Adresse: E-Mail mit Link und Code; Code meldet an (Sitzung EMAIL), danach verbraucht", async () => {
    const res = await call(requestRoute, { email: "ANNA@alpha.example", returnTo: "/portal/tickets/5", language: "DE" });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ sent: true });
    const { mail, code, token } = fromMail();
    expect(mail.to).toEqual(["anna@alpha.example"]);
    expect(mail.subject).toBe("Ihr Anmeldelink für das xperteer Kundenportal");
    expect(mail.bodyHtml).toContain("/portal/anmelden/link?token=");
    expect(mail.bodyHtml).toContain(encodeURIComponent("/portal/tickets/5"));
    // Nur Hashes gespeichert.
    const row = await prisma.portalLoginCode.findFirstOrThrow();
    expect(JSON.stringify(row)).not.toContain(token);
    expect(JSON.stringify(row)).not.toContain(code);

    const verified = await call(verifyRoute, { email: "anna@alpha.example", code, returnTo: "/portal/tickets/5" });
    expect(verified.status).toBe(200);
    expect(verified.json).toEqual({ ok: true, redirect: "/portal/tickets/5" });
    const cookieToken = /sd_portal=([^;]+)/.exec(verified.cookie ?? "")![1]!;
    const session = await resolvePortalSession(cookieToken);
    expect(session?.contact.id).toBe(f.contactA.id);
    expect((await prisma.portalSession.findFirstOrThrow()).authMethod).toBe("EMAIL");
    // Einmalig: weder Code noch Link funktionieren ein zweites Mal.
    expect((await call(verifyRoute, { email: "anna@alpha.example", code })).status).toBe(401);
    expect((await call(verifyRoute, { token })).status).toBe(401);
  });

  it("Link meldet an; unbekannte bzw. nicht freigeschaltete Adressen erhalten nichts – bei gleicher Antwort", async () => {
    await call(requestRoute, { email: "anna@alpha.example" });
    const { token } = fromMail();
    expect((await call(verifyRoute, { token })).status).toBe(200);

    graph.directMails.length = 0;
    const unknown = await call(requestRoute, { email: "niemand@alpha.example" });
    const notEnabled = await call(requestRoute, { email: "bernd@beta.example" });
    expect(unknown.json).toEqual({ sent: true });
    expect(notEnabled.json).toEqual({ sent: true });
    expect(graph.directMails).toHaveLength(0);
    expect(await prisma.auditLog.count({ where: { action: "portal.login_denied" } })).toBe(2);
  });

  it("falscher Code: nach 5 Versuchen gesperrt; abgelaufen; Zugang inzwischen entzogen", async () => {
    await call(requestRoute, { email: "anna@alpha.example" });
    const { code } = fromMail();
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) expect((await call(verifyRoute, { email: "anna@alpha.example", code: wrong })).status).toBe(401);
    expect((await call(verifyRoute, { email: "anna@alpha.example", code })).status).toBe(401);

    emailLoginLimiter.reset();
    await requestEmailLogin({ email: "anna@alpha.example", returnTo: "/portal", language: "DE" }, {});
    await emailLoginIdle();
    const second = fromMail();
    await prisma.portalLoginCode.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(redeemEmailLogin({ token: second.token })).rejects.toThrow(/ungültig oder abgelaufen/);

    emailLoginLimiter.reset();
    await requestEmailLogin({ email: "anna@alpha.example", returnTo: "/portal", language: "DE" }, {});
    await emailLoginIdle();
    const third = fromMail();
    await prisma.contact.update({ where: { id: f.contactA.id }, data: { portalAccess: false } });
    await expect(redeemEmailLogin({ token: third.token })).rejects.toThrow(/ungültig/);
  });

  it("höchstens 3 E-Mails je Adresse in 15 Minuten; englische Ansprechpartner erhalten Englisch", async () => {
    await prisma.contact.update({ where: { id: f.contactA.id }, data: { language: "EN" } });
    for (let i = 0; i < 3; i++) expect((await call(requestRoute, { email: "anna@alpha.example" })).status).toBe(200);
    expect((await call(requestRoute, { email: "anna@alpha.example" })).status).toBe(429);
    expect(graph.directMails).toHaveLength(3);
    expect(graph.directMails[0]!.subject).toBe("Your sign-in link for the xperteer Customer Portal");
  });

  it("falsche Codes sperren nur den Code – der Link aus der E-Mail bleibt gültig (kein Aussperren durch Dritte)", async () => {
    await call(requestRoute, { email: "anna@alpha.example" });
    const { code, token } = fromMail();
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) await call(verifyRoute, { email: "anna@alpha.example", code: wrong });
    expect((await call(verifyRoute, { email: "anna@alpha.example", code })).status).toBe(401);
    expect((await call(verifyRoute, { token })).status).toBe(200);
  });

  it("höchstens 10 falsche Codes je Ansprechpartner am Tag – danach hilft auch ein neuer, richtiger Code nicht, nur der Link", async () => {
    for (let round = 0; round < 2; round++) {
      emailLoginLimiter.reset();
      await call(requestRoute, { email: "anna@alpha.example" });
      const { code } = fromMail();
      const wrong = code === "000000" ? "111111" : "000000";
      for (let i = 0; i < 5; i++) expect((await call(verifyRoute, { email: "anna@alpha.example", code: wrong })).status).toBe(401);
    }
    emailLoginLimiter.reset();
    await call(requestRoute, { email: "anna@alpha.example" });
    const fresh = fromMail();
    expect((await call(verifyRoute, { email: "anna@alpha.example", code: fresh.code })).status).toBe(401);
    expect(await prisma.auditLog.count({ where: { action: "portal.login_denied", entityId: f.contactA.id } })).toBe(1);
    expect((await call(verifyRoute, { token: fresh.token })).status).toBe(200);
  });

  it("Einladungen haben keinen Code: nur der Link meldet an", async () => {
    const invite = await issueLoginCode(f.contactA.id, 7 * 24 * 3600_000, "/portal", undefined, { withCode: false });
    expect(invite.code).toBeNull();
    expect((await prisma.portalLoginCode.findUniqueOrThrow({ where: { id: invite.row.id } })).codeHash).toBe("");
    // Kein Code der Welt passt – und Rateversuche verbrauchen die Einladung nicht.
    for (const guess of ["000000", "123456", "999999"]) expect((await call(verifyRoute, { email: "anna@alpha.example", code: guess })).status).toBe(401);
    expect((await prisma.portalLoginCode.findUniqueOrThrow({ where: { id: invite.row.id } })).attempts).toBe(0);
    const token = /token=([A-Za-z0-9_-]+)/.exec(invite.link)![1]!;
    expect((await call(verifyRoute, { token })).status).toBe(200);
  });

  it("die Antwort auf die Anfrage kommt, bevor geprüft und gesendet ist – gleich für bekannte und unbekannte Adressen", async () => {
    const before = graph.directMails.length;
    const known = await requestEmailLogin({ email: "anna@alpha.example", returnTo: "/portal", language: "DE" }, {});
    // Noch nichts gesendet: Versand und Prüfung laufen im Hintergrund.
    expect(graph.directMails.length).toBe(before);
    const unknown = await requestEmailLogin({ email: "niemand@alpha.example", returnTo: "/portal", language: "DE" }, {});
    expect(known).toEqual(unknown);
    await emailLoginIdle();
    expect(graph.directMails.length).toBe(before + 1);
  });

  it("ohne E-Mail-Anbindung keine Anmeldung per E-Mail", async () => {
    const { disableMail, pointAppAtFakeGraph } = await import("./mail-helpers");
    disableMail();
    try {
      expect((await call(requestRoute, { email: "anna@alpha.example" })).status).toBe(401);
    } finally {
      pointAppAtFakeGraph(graph);
    }
  });
});
