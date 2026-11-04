import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as settingsRoute, PATCH as settingsPatchRoute } from "@/app/api/v1/admin/lexware/route";
import { POST as syncRoute } from "@/app/api/v1/admin/lexware/sync/route";
import { POST as testRoute } from "@/app/api/v1/admin/lexware/test/route";
import { GET as auditRoute } from "@/app/api/v1/admin/audit/route";
import { GET as organizationRoute } from "@/app/api/v1/organizations/[id]/route";
import { prisma, withAdvisoryLock } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { ConflictError } from "@/lib/errors";
import { decryptSecret } from "@/lib/secret-box";
import { createSession, SESSION_COOKIE } from "@/modules/auth/session";
import { getLexwareSettings, syncLexwareNow, testLexwareConnection, updateLexwareSettings } from "@/modules/lexware/admin";
import { setLexwareTiming } from "@/modules/lexware/client";
import { lexwareSettingsSchema } from "@/modules/lexware/schemas";
import { LEXWARE_KEY_PURPOSE, runLexwareSync } from "@/modules/lexware/sync";
import { workerCtx } from "@/lib/context";
import { createTicket } from "@/modules/tickets/service";
import { JOBS, scheduledLexwareSync } from "@/worker/jobs";
import { companyContact, FakeLexware, lexwareId, personContact, vendorContact } from "../support/fake-lexware";
import { seedFixtures, type Fixtures } from "./helpers";

let fake: FakeLexware;
let f: Fixtures;
/** Wartezeiten des Adapters (Drosselung und Backoff), ohne wirklich zu warten. */
let sleeps: number[] = [];

beforeAll(async () => {
  fake = new FakeLexware();
  await fake.start();
  process.env.LEXWARE_API_BASE_URL = fake.origin;
  resetEnvCache();
});
afterAll(async () => {
  setLexwareTiming(undefined);
  delete process.env.LEXWARE_API_BASE_URL;
  resetEnvCache();
  await fake.stop();
});
beforeEach(async () => {
  f = await seedFixtures();
  await prisma.organization.update({ where: { id: f.orgA.id }, data: { domains: ["alpha.example"] } });
  fake.reset();
  sleeps = [];
  // Virtuelle Uhr: Wartezeiten werden festgehalten und lassen die Zeit des Adapters voranschreiten.
  let clock = Date.now();
  setLexwareTiming({
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
  });
});

const settings = (input: unknown) => lexwareSettingsSchema.parse(input);
async function configure(enabled = true) {
  await updateLexwareSettings(f.adminCtx, settings({ apiKey: fake.apiKey, enabled }));
}
async function sync() {
  const { result } = await syncLexwareNow(f.adminCtx);
  expect(result.error).toBeNull();
  return result;
}
const orgByLexware = (id: string) => prisma.organization.findUnique({ where: { lexwareId: id }, include: { contacts: { orderBy: { email: "asc" } } } });

async function request<P extends Record<string, string>>(route: (req: NextRequest, ctx: { params: Promise<P> }) => Promise<Response>, user: { id: string }, options: { method?: string; body?: unknown; params?: P; url?: string } = {}) {
  const { token } = await createSession({ userId: user.id, authMethod: "DEV" });
  const req = new NextRequest(options.url ?? "http://localhost:3000/api/v1/admin/lexware", {
    method: options.method ?? "GET",
    headers: { cookie: `${SESSION_COOKIE}=${token}`, ...(options.body !== undefined ? { "content-type": "application/json", origin: "http://localhost:3000" } : {}) },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const res = await route(req, { params: Promise.resolve(options.params ?? ({} as P)) });
  const text = await res.text();
  return { status: res.status, text, json: text ? (JSON.parse(text) as Record<string, unknown>) : null };
}

describe("Lexware Office: API-Schlüssel", () => {
  it("speichert den Schlüssel verschlüsselt und gibt ihn nie heraus", async () => {
    const patched = await request(settingsPatchRoute, f.admin, { method: "PATCH", body: { apiKey: fake.apiKey } });
    expect(patched.status).toBe(200);
    expect(patched.text).not.toContain(fake.apiKey);
    expect(patched.json).toMatchObject({ encryptionConfigured: true, enabled: true, apiKey: { stored: true, last4: "1234" } });

    const row = await prisma.lexwareSettings.findUniqueOrThrow({ where: { id: "default" } });
    expect(row.apiKeyEncrypted).toMatch(/^v1:/);
    expect(row.apiKeyEncrypted).not.toContain(fake.apiKey);
    expect(decryptSecret(row.apiKeyEncrypted!, LEXWARE_KEY_PURPOSE)).toBe(fake.apiKey);

    const got = await request(settingsRoute, f.admin);
    expect(got.text).not.toContain(fake.apiKey);
    expect(got.text).not.toContain(row.apiKeyEncrypted!);

    // Audit: dass der Schlüssel gesetzt wurde – nicht der Schlüssel selbst.
    const entries = await prisma.auditLog.findMany({ where: { action: "lexware.settings_update" } });
    expect(entries.map((e) => e.metadata)).toEqual([{ apiKey: "set", enabled: true }]);
    expect(JSON.stringify(await prisma.auditLog.findMany())).not.toContain(fake.apiKey);
    const audit = await request(auditRoute, f.admin, { url: "http://localhost:3000/api/v1/admin/audit?action=lexware." });
    expect(audit.text).not.toContain(fake.apiKey);

    // Ersetzen und Entfernen.
    await updateLexwareSettings(f.adminCtx, settings({ apiKey: "neuer-schluessel-WXYZ" }));
    expect((await getLexwareSettings(f.adminCtx)).apiKey).toMatchObject({ stored: true, last4: "WXYZ" });
    const removed = await updateLexwareSettings(f.adminCtx, settings({ apiKey: null }));
    expect(removed).toMatchObject({ enabled: false, apiKey: { stored: false, last4: null } });
    expect(await prisma.lexwareSettings.findUniqueOrThrow({ where: { id: "default" } })).toMatchObject({ apiKeyEncrypted: null, apiKeyLast4: null, enabled: false });
    expect((await prisma.auditLog.findMany({ where: { action: "lexware.settings_update" }, orderBy: { at: "asc" } })).map((e) => e.metadata)).toEqual([
      { apiKey: "set", enabled: true },
      { apiKey: "replaced" },
      { apiKey: "removed", enabled: false },
    ]);
  });

  it("lehnt Speichern ohne SETTINGS_ENCRYPTION_KEY, Einschalten ohne Schlüssel und ungültige Schlüssel ab", async () => {
    const saved = process.env.SETTINGS_ENCRYPTION_KEY;
    delete process.env.SETTINGS_ENCRYPTION_KEY;
    resetEnvCache();
    try {
      const res = await request(settingsPatchRoute, f.admin, { method: "PATCH", body: { apiKey: fake.apiKey } });
      expect(res.status).toBe(409);
      expect(res.json).toMatchObject({ error: { code: "settings_key_missing" } });
      expect((await request(settingsRoute, f.admin)).json).toMatchObject({ encryptionConfigured: false });
      expect(await prisma.lexwareSettings.count()).toBe(0);
    } finally {
      process.env.SETTINGS_ENCRYPTION_KEY = saved;
      resetEnvCache();
    }
    expect((await request(settingsPatchRoute, f.admin, { method: "PATCH", body: { enabled: true } })).status).toBe(400);
    expect((await request(settingsPatchRoute, f.admin, { method: "PATCH", body: { apiKey: "mit leerzeichen 123" } })).status).toBe(400);
  });

  it("ist Administratoren vorbehalten", async () => {
    for (const [route, method] of [[settingsRoute, "GET"], [settingsPatchRoute, "PATCH"], [testRoute, "POST"], [syncRoute, "POST"]] as const) {
      const res = await request(route, f.agent, { method, body: method === "GET" ? undefined : {} });
      expect(res.status, method).toBe(403);
    }
  });

  it("meldet einen nicht mehr entschlüsselbaren Schlüssel verständlich", async () => {
    await configure();
    const saved = process.env.SETTINGS_ENCRYPTION_KEY;
    process.env.SETTINGS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
    resetEnvCache();
    try {
      const test = await testLexwareConnection(f.adminCtx);
      expect(test.ok).toBe(false);
      expect(test.steps[0]).toMatchObject({ step: "API-Schlüssel", ok: false });
      expect(test.steps[0]!.message).toContain("lässt sich nicht entschlüsseln");
      const { result } = await syncLexwareNow(f.adminCtx);
      expect(result.ok).toBe(false);
      expect(result.error).toContain("Bitte neu eingeben");
    } finally {
      process.env.SETTINGS_ENCRYPTION_KEY = saved;
      resetEnvCache();
    }
  });
});

describe("Lexware Office: Verbindungstest", () => {
  it("prüft Anmeldung und Leserecht – mit gültigem und ungültigem Schlüssel", async () => {
    await configure();
    fake.contacts = [companyContact({ name: "Eins GmbH" }), personContact({ firstName: "Paula", lastName: "Privat" }), vendorContact("Lieferant AG")];
    const ok = await request(testRoute, f.admin, { method: "POST", body: {} });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ ok: true });
    const steps = (ok.json as { steps: { step: string; ok: boolean; message: string }[] }).steps;
    expect(steps.map((s) => [s.step, s.ok])).toEqual([["API-Schlüssel", true], ["Anmeldung", true], ["Kontakte lesen", true]]);
    expect(steps[1]!.message).toBe("Verbunden mit „xperteer GmbH (Testmandant)“.");
    expect(steps[2]!.message).toContain("2 Kontakte mit Kundenrolle");
    expect(fake.requests.every((r) => r.authorization === `Bearer ${fake.apiKey}` && r.accept === "application/json" && r.method === "GET")).toBe(true);

    fake.apiKey = "ein-anderer-schluessel";
    const bad = await testLexwareConnection(f.adminCtx);
    expect(bad.ok).toBe(false);
    expect(bad.steps[1]).toMatchObject({ step: "Anmeldung", ok: false });
    expect(bad.steps[1]!.message).toContain("API-Schlüssel ungültig");
    expect((await prisma.auditLog.findMany({ where: { action: "lexware.test" }, orderBy: { at: "asc" } })).map((e) => e.metadata)).toEqual([
      { ok: true, failedStep: null },
      { ok: false, failedStep: "Anmeldung" },
    ]);
  });
});

describe("Lexware Office: Kundenabgleich", () => {
  it("übernimmt nur Firmen über mehrere Seiten, mit Ansprechpartnern und Domains ohne Freemail", async () => {
    await configure();
    fake.maxPageSize = 2;
    const muster = companyContact({
      name: "Muster Maschinenbau GmbH",
      number: 10001,
      emails: { business: ["info@muster.example"], private: ["chef@privat.example"], other: ["muster@gmail.com"] },
      persons: [
        { firstName: "Erika", lastName: "Muster", emailAddress: "Erika.Muster@muster.example", phoneNumber: "+49 89 1", primary: true },
        { firstName: "Max", lastName: "Mobil", emailAddress: "max.mobil@web.de" },
        { firstName: "Ohne", lastName: "Mail" },
      ],
      billing: { street: "Musterstraße 1", zip: "80331", city: "München" },
      phone: "+49 89 1000",
    });
    fake.contacts = [
      muster,
      personContact({ firstName: "Paula", lastName: "Privat", email: "paula@gmx.de" }),
      companyContact({ name: "Zweite Firma KG", number: 10002, emails: { business: ["kontakt@zweite.example"] } }),
      companyContact({ name: "Dritte AG", number: 10003 }),
      vendorContact("Nur Lieferant GmbH"),
      companyContact({ name: "Vierte GmbH", number: 10004 }),
    ];
    const result = await sync();
    expect(result.pages).toBe(3);
    expect(fake.requests.map((r) => r.path)).toEqual(["/v1/contacts?customer=true&page=0&size=250", "/v1/contacts?customer=true&page=1&size=250", "/v1/contacts?customer=true&page=2&size=250"]);
    expect(result.counts).toMatchObject({ fetched: 5, created: 4, updated: 0, skipped: 1, errors: 0, contactsCreated: 2, domainsAdded: 2, conflicts: 0 });

    const org = await orgByLexware(muster.id);
    expect(org).toMatchObject({ name: "Muster Maschinenbau GmbH", customerNumber: "10001", lexwareCustomerNumber: "10001", lexwareVersion: 1, address: "Musterstraße 1\n80331 München", phone: "+49 89 1000", domains: ["muster.example"], isActive: true, notes: null });
    expect(org!.logoFetchRequestedAt).not.toBeNull();
    expect(org!.contacts.map((c) => [c.email, c.firstName, c.lastName, c.phone, c.isPrimary, c.lexwareSyncedAt !== null])).toEqual([
      ["erika.muster@muster.example", "Erika", "Muster", "+49 89 1", true, true],
      ["max.mobil@web.de", "Max", "Mobil", null, false, true],
    ]);
    expect(await prisma.organization.count({ where: { name: { in: ["Paula Privat", "Nur Lieferant GmbH"] } } })).toBe(0);
    expect(await prisma.organization.count({ where: { domains: { hasSome: ["gmail.com", "web.de", "privat.example"] } } })).toBe(0);

    // Zustand und Audit
    const status = await getLexwareSettings(f.adminCtx);
    expect(status.lastRun).toMatchObject({ trigger: "manual", error: null, counts: { created: 4, skipped: 1 } });
    expect(status.lastSuccessAt).not.toBeNull();
    expect(await prisma.auditLog.count({ where: { action: "organization.create", metadata: { path: ["source"], equals: "lexware" } } })).toBe(4);
    expect(await prisma.auditLog.count({ where: { action: "lexware.sync" } })).toBe(1);
  });

  it("hält die Ratenbegrenzung ein: mindestens 500 ms zwischen zwei Anfragen", async () => {
    setLexwareTiming(undefined);
    await configure();
    fake.maxPageSize = 1;
    fake.contacts = [companyContact({ name: "A GmbH" }), companyContact({ name: "B GmbH" }), companyContact({ name: "C GmbH" })];
    await sync();
    const times = fake.requests.map((r) => r.at);
    expect(times).toHaveLength(3);
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(495);
  });

  it("wartet bei 429 – mit und ohne Retry-After – und setzt dann fort", async () => {
    await configure();
    fake.contacts = [companyContact({ name: "Geduld GmbH" })];
    fake.failNext({ path: /contacts/, status: 429, times: 2 });
    const result = await sync();
    expect(result.counts.created).toBe(1);
    expect(fake.requests).toHaveLength(3);
    expect(sleeps.filter((ms) => ms >= 1000)).toEqual([1000, 2000]);

    sleeps = [];
    fake.failNext({ path: /contacts/, status: 429, times: 1, retryAfter: "3" });
    await sync();
    expect(sleeps).toContain(3000);
  });

  it("bricht nach zu vielen 429 ab, ohne etwas zu verlieren, und meldet 401 als ungültigen Schlüssel", async () => {
    await configure();
    fake.contacts = [companyContact({ name: "Erste GmbH" })];
    fake.failNext({ path: /contacts/, status: 429, times: 10 });
    const { result } = await syncLexwareNow(f.adminCtx);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("zu viele Anfragen (429)");
    expect(sleeps.filter((ms) => ms >= 1000)).toEqual([1000, 2000, 4000, 8000, 16000]);

    fake.reset();
    fake.apiKey = "anderer-schluessel";
    const second = await syncLexwareNow(f.adminCtx);
    expect(second.result.ok).toBe(false);
    expect(second.result.error).toMatch(/^API-Schlüssel ungültig/);
    expect(await prisma.organization.count({ where: { lexwareId: { not: null } } })).toBe(0);
    const status = await getLexwareSettings(f.adminCtx);
    expect(status.lastRun?.error).toMatch(/^API-Schlüssel ungültig/);
    expect((await prisma.auditLog.findMany({ where: { action: "lexware.sync" }, orderBy: { at: "asc" } })).map((e) => (e.metadata as { ok: boolean }).ok)).toEqual([false, false]);
  });

  it("wiederholt vorübergehende Serverfehler", async () => {
    await configure();
    fake.contacts = [companyContact({ name: "Wackel GmbH" })];
    fake.failNext({ path: /contacts/, status: 503, times: 2 });
    expect((await sync()).counts.created).toBe(1);
  });

  it("verknüpft beim ersten Abgleich über Kundennummer, sonst eindeutigen Namen – und danach über die Kennung", async () => {
    await configure();
    const byNumber = await prisma.organization.create({ data: { name: "Ganz anderer Name", customerNumber: "10050" } });
    const byName = await prisma.organization.create({ data: { name: "  gamma   handel gmbh ", customerNumber: "SAP-C001", phone: "+49 30 1" } });
    await prisma.organization.createMany({ data: [{ name: "Doppelt GmbH" }, { name: "DOPPELT GMBH" }] });
    const numberContact = companyContact({ name: "Nummer AG", number: 10050 });
    const nameContact = companyContact({ name: "Gamma Handel GmbH", number: 10051, billing: { street: "Hauptstr. 2", zip: "10115", city: "Berlin" } });
    const doubleContact = companyContact({ name: "Doppelt GmbH", number: 10052 });
    fake.contacts = [numberContact, nameContact, doubleContact];

    const first = await sync();
    expect(first.counts).toMatchObject({ created: 1, updated: 2 });
    expect(await prisma.organization.findUniqueOrThrow({ where: { id: byNumber.id } })).toMatchObject({ lexwareId: numberContact.id, name: "Nummer AG", customerNumber: "10050" });
    // Eigene Kundennummer (z. B. SAP) bleibt; Name und Anschrift kommen aus Lexware; Telefon ohne Lexware-Wert bleibt.
    expect(await prisma.organization.findUniqueOrThrow({ where: { id: byName.id } })).toMatchObject({ lexwareId: nameContact.id, name: "Gamma Handel GmbH", customerNumber: "SAP-C001", lexwareCustomerNumber: "10051", address: "Hauptstr. 2\n10115 Berlin", phone: "+49 30 1" });
    expect(await prisma.organization.count({ where: { name: { equals: "Doppelt GmbH", mode: "insensitive" } } })).toBe(3);
    expect(first.issues.map((i) => i.message)).toContainEqual(expect.stringContaining("Mehrere vorhandene Kunden tragen diesen Namen"));
    const linkAudit = await prisma.auditLog.findFirstOrThrow({ where: { action: "organization.update", entityId: byName.id } });
    expect(linkAudit.metadata).toMatchObject({ source: "lexware", linked: true, lexwareCustomerNumber: "10051" });

    // Umbenannt in Lexware: Treffer über die gespeicherte Kennung, nicht über den Namen.
    fake.contacts[0] = { ...numberContact, version: 2, company: { ...(numberContact.company as object), name: "Nummer AG & Co. KG" } };
    const second = await sync();
    expect(second.counts).toMatchObject({ created: 0, updated: 1, unchanged: 2 });
    expect(await prisma.organization.findUniqueOrThrow({ where: { id: byNumber.id } })).toMatchObject({ name: "Nummer AG & Co. KG", lexwareVersion: 2 });
  });

  it("ist idempotent: ein zweiter Lauf ändert nichts und schreibt keine weiteren Einträge", async () => {
    await configure();
    fake.contacts = [
      companyContact({ name: "Stabil GmbH", emails: { business: ["info@stabil.example"] }, persons: [{ firstName: "Sina", lastName: "Stabil", emailAddress: "sina@stabil.example" }], billing: { street: "Weg 1", zip: "1010", city: "Wien", countryCode: "AT" } }),
      companyContact({ name: "Ruhig AG", persons: [{ lastName: "Ruhe", emailAddress: "ruhe@ruhig.example" }] }),
    ];
    await sync();
    const before = { orgs: await prisma.organization.findMany({ orderBy: { id: "asc" } }), contacts: await prisma.contact.findMany({ orderBy: { id: "asc" } }), audit: await prisma.auditLog.count() };
    const second = await sync();
    expect(second.counts).toMatchObject({ created: 0, updated: 0, unchanged: 2, contactsCreated: 0, contactsUpdated: 0, domainsAdded: 0, errors: 0 });
    expect(await prisma.organization.findMany({ orderBy: { id: "asc" } })).toEqual(before.orgs);
    expect(await prisma.contact.findMany({ orderBy: { id: "asc" } })).toEqual(before.contacts);
    // Nur der Eintrag des (von Hand gestarteten) Laufs kommt hinzu.
    expect(await prisma.auditLog.count()).toBe(before.audit + 1);
    // Der stündliche Lauf ohne Änderungen protokolliert nichts.
    expect(await scheduledLexwareSync()).toMatchObject({ unchanged: 2, failed: 0 });
    expect(await prisma.auditLog.count()).toBe(before.audit + 1);
  });

  it("nimmt keine Domain weg und legt keine Ansprechpartner anderer Kunden an", async () => {
    await configure();
    const conflict = companyContact({
      name: "Konflikt GmbH",
      emails: { business: ["info@alpha.example", "info@konflikt.example"] },
      persons: [
        { firstName: "Anna", lastName: "Albrecht", emailAddress: "ANNA@alpha.example" },
        { firstName: "Karl", lastName: "Konflikt", emailAddress: "karl@konflikt.example" },
      ],
    });
    fake.contacts = [conflict];
    const result = await sync();
    expect(result.counts).toMatchObject({ created: 1, contactsCreated: 1, contactsSkipped: 1, conflicts: 2 });
    const org = await orgByLexware(conflict.id);
    expect(org!.domains).toEqual(["konflikt.example"]);
    expect(org!.contacts.map((c) => c.email)).toEqual(["karl@konflikt.example"]);
    expect((await prisma.organization.findUniqueOrThrow({ where: { id: f.orgA.id } })).domains).toEqual(["alpha.example"]);
    expect(await prisma.contact.count({ where: { email: "anna@alpha.example" } })).toBe(1);
    expect(result.issues.map((i) => i.message)).toEqual([
      "Domain alpha.example ist bereits beim Kunden „Alpha Maschinenbau GmbH“ hinterlegt – nicht übernommen.",
      "Ansprechpartner anna@alpha.example ist bereits beim Kunden „Alpha Maschinenbau GmbH“ hinterlegt – nicht übernommen.",
    ]);
    // Kundennummer eines anderen Kunden wird nicht übernommen.
    const taken = companyContact({ name: "Nummernkonflikt GmbH", number: 777 });
    await prisma.organization.update({ where: { id: f.orgB.id }, data: { customerNumber: "777", lexwareId: lexwareId() } });
    fake.contacts = [taken];
    const second = await sync();
    expect((await orgByLexware(taken.id))!.customerNumber).toBeNull();
    expect(second.issues[0]!.message).toBe("Kundennummer 777 gehört bereits dem Kunden „Beta Logistik AG“ – nicht übernommen.");
  });

  it("gleicht Ansprechpartner über die E-Mail-Adresse ab, ändert Namen und löscht nie", async () => {
    await configure();
    const id = lexwareId();
    const org = await prisma.organization.create({ data: { name: "Kontakt GmbH", lexwareId: id } });
    const manual = await prisma.contact.create({ data: { organizationId: org.id, firstName: "Mia", lastName: "Manuell", email: "Mia.Manuell@Kontakt.example", position: "IT-Leitung", isPrimary: true } });
    const onlyHere = await prisma.contact.create({ data: { organizationId: org.id, lastName: "Nur Hier", email: "nur.hier@kontakt.example" } });
    fake.contacts = [companyContact({ id, name: "Kontakt GmbH", persons: [{ firstName: "Mia", lastName: "Neumann", emailAddress: "mia.manuell@kontakt.example", phoneNumber: "+49 1", primary: true }, { emailAddress: "abgeleitet.name@kontakt.example" }] })];
    const result = await sync();
    expect(result.counts).toMatchObject({ contactsCreated: 1, contactsUpdated: 1 });
    expect(await prisma.contact.findUniqueOrThrow({ where: { id: manual.id } })).toMatchObject({ firstName: "Mia", lastName: "Neumann", phone: "+49 1", position: "IT-Leitung", isPrimary: true, email: "Mia.Manuell@Kontakt.example" });
    expect(await prisma.contact.findUniqueOrThrow({ where: { id: onlyHere.id } })).toMatchObject({ lastName: "Nur Hier", isActive: true });
    const derived = await prisma.contact.findFirstOrThrow({ where: { email: "abgeleitet.name@kontakt.example" } });
    expect(derived).toMatchObject({ firstName: "Abgeleitet", lastName: "Name", isPrimary: false });

    // Von Hand gepflegter Name bleibt, wenn Lexware keinen Namen nennt.
    await prisma.contact.update({ where: { id: derived.id }, data: { firstName: "Dora", lastName: "Gepflegt" } });
    // In Lexware entfernte Ansprechpartner bleiben im ServiceDesk.
    fake.contacts = [companyContact({ id, name: "Kontakt GmbH", persons: [{ emailAddress: "abgeleitet.name@kontakt.example" }] })];
    const second = await sync();
    expect(second.counts).toMatchObject({ contactsCreated: 0, contactsUpdated: 0 });
    expect(await prisma.contact.findUniqueOrThrow({ where: { id: derived.id } })).toMatchObject({ firstName: "Dora", lastName: "Gepflegt" });
    expect(await prisma.contact.count({ where: { organizationId: org.id } })).toBe(3);
  });

  it("legt archivierte Kontakte nicht an, deaktiviert verknüpfte und reaktiviert nur, was der Abgleich deaktiviert hat", async () => {
    await configure();
    const linked = companyContact({ name: "Archiv GmbH", persons: [{ lastName: "Alt", emailAddress: "alt@archiv.example" }] });
    const manual = companyContact({ name: "Manuell inaktiv GmbH" });
    fake.contacts = [linked, manual, companyContact({ name: "Nie Kunde GmbH", archived: true })];
    await sync();
    expect(await prisma.organization.count({ where: { name: "Nie Kunde GmbH" } })).toBe(0);
    await prisma.organization.update({ where: { lexwareId: manual.id }, data: { isActive: false } });

    fake.contacts = [
      { ...linked, archived: true, company: { name: "Archiv GmbH", contactPersons: [{ lastName: "Neu", emailAddress: "neu@archiv.example" }] } },
      { ...manual, archived: true },
    ];
    const archived = await sync();
    expect(archived.counts).toMatchObject({ archived: 1, contactsCreated: 0 });
    expect(await orgByLexware(linked.id)).toMatchObject({ isActive: false, lexwareArchived: true });
    expect((await orgByLexware(linked.id))!.contacts.map((c) => c.email)).toEqual(["alt@archiv.example"]);
    expect(await orgByLexware(manual.id)).toMatchObject({ isActive: false, lexwareArchived: false });

    fake.contacts = [linked, manual];
    await sync();
    expect(await orgByLexware(linked.id)).toMatchObject({ isActive: true, lexwareArchived: false });
    expect(await orgByLexware(manual.id)).toMatchObject({ isActive: false });
    // Nichts wird gelöscht.
    expect(await prisma.organization.count({ where: { lexwareId: { not: null } } })).toBe(2);
  });

  it("löscht in Lexware gelöschte Kunden ohne Verlauf und deaktiviert die mit Tickets", async () => {
    await configure();
    const empty = companyContact({ name: "Leer GmbH", persons: [{ lastName: "Weg", emailAddress: "weg@leer.example" }] });
    const busy = companyContact({ name: "Mit Ticket GmbH" });
    const stays = companyContact({ name: "Bleibt GmbH" });
    fake.contacts = [empty, busy, stays];
    await sync();
    const busyOrg = (await orgByLexware(busy.id))!;
    await createTicket(f.adminCtx, { subject: "Offener Fall", descriptionHtml: "<p>x</p>", organizationId: busyOrg.id, priority: "NORMAL", channel: "MANUAL", tags: [] });

    fake.contacts = [stays];
    const result = await sync();
    expect(result.counts).toMatchObject({ deleted: 1, removedDeactivated: 1 });
    expect(await orgByLexware(empty.id)).toBeNull();
    expect(await prisma.contact.count({ where: { email: "weg@leer.example" } })).toBe(0);
    expect(await orgByLexware(busy.id)).toMatchObject({ isActive: false, lexwareArchived: true });
    expect(await prisma.ticket.count({ where: { organizationId: busyOrg.id } })).toBe(1);
    expect(await orgByLexware(stays.id)).toMatchObject({ isActive: true });

    // Taucht der Kunde wieder auf, wird er wie nach einer Archivierung reaktiviert.
    fake.contacts = [stays, busy];
    await sync();
    expect(await orgByLexware(busy.id)).toMatchObject({ isActive: true, lexwareArchived: false });
  });

  it("löscht nichts, wenn auffällig viele Kunden auf einmal fehlen", async () => {
    await configure();
    const many = Array.from({ length: 12 }, (_, i) => companyContact({ name: `Firma ${i} GmbH` }));
    fake.contacts = many;
    await sync();
    fake.contacts = [many[0]!];
    const result = await sync();
    expect(result.counts).toMatchObject({ deleted: 0, removedDeactivated: 0 });
    expect(result.issues.some((i) => i.message.includes("Zur Sicherheit wurde nichts gelöscht"))).toBe(true);
    expect(await prisma.organization.count({ where: { lexwareId: { not: null } } })).toBe(12);
  });

  it("überspringt fehlerhafte Einträge, ohne den Lauf abzubrechen", async () => {
    await configure();
    const good = companyContact({ name: "Gut GmbH" });
    fake.contacts = [{ id: "keine-uuid", roles: { customer: { number: 1 } }, company: { name: "Kaputt GmbH" } }, good, { ...companyContact({ name: "X" }) }];
    const result = await sync();
    expect(result.ok).toBe(true);
    expect(result.counts).toMatchObject({ fetched: 3, created: 1, errors: 1, skipped: 1 });
    expect(await orgByLexware(good.id)).not.toBeNull();
    expect(result.issues.map((i) => i.message)).toEqual(["Der Kontakt hat ein unerwartetes Format und wurde übersprungen.", "Firmenname fehlt oder ist kürzer als 2 Zeichen"]);
  });

  it("läuft nie zweimal gleichzeitig und nur, wenn eingeschaltet", async () => {
    await expect(syncLexwareNow(f.adminCtx)).rejects.toThrow(/kein API-Schlüssel/);
    await configure(false);
    await expect(syncLexwareNow(f.adminCtx)).rejects.toThrow(ConflictError);
    expect(await scheduledLexwareSync()).toEqual({});
    expect(fake.requests).toHaveLength(0);

    await updateLexwareSettings(f.adminCtx, settings({ enabled: true }));
    const outcome = await withAdvisoryLock("lexware.sync", () => runLexwareSync(workerCtx(), "schedule"));
    expect(outcome).toEqual({ acquired: true, result: { state: "busy" } });
    const res = await request(syncRoute, f.admin, { method: "POST", body: {} });
    expect(res.status).toBe(200);
    expect(JOBS["lexware.sync"].everyMs).toBe(60 * 60_000);
  });

  it("zeigt auf der Kundenseite, dass der Kunde aus Lexware stammt", async () => {
    await configure();
    const contact = companyContact({ name: "Sichtbar GmbH", number: 4711 });
    fake.contacts = [contact];
    await sync();
    const org = await orgByLexware(contact.id);
    const res = await request(organizationRoute, f.admin, { params: { id: org!.id } });
    expect(res.json).toMatchObject({ name: "Sichtbar GmbH", lexware: { customerNumber: "4711", archived: false } });
    expect(res.text).not.toContain(contact.id);
  });
});
