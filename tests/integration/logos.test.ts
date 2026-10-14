import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DELETE as logoDeleteRoute, GET as logoRoute, POST as logoUploadRoute } from "@/app/api/v1/organizations/[id]/logo/route";
import { prisma } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { storage } from "@/modules/attachments/storage";
import { createSession, SESSION_COOKIE } from "@/modules/auth/session";
import { findLogoForDomain, type LogoSearchOptions } from "@/modules/logos/fetch";
import { LogoFetchError } from "@/modules/logos/net";
import { getOrganizationLogoFile, processLogoQueue, removeOrganizationLogo, searchOrganizationLogo, uploadOrganizationLogo } from "@/modules/logos/service";
import { createOrganization, getOrganization, updateOrganization } from "@/modules/organizations/service";
import { createTicket, getTicket, listTickets } from "@/modules/tickets/service";
import { solidPng } from "../support/png";
import { seedFixtures, type Fixtures } from "./helpers";

/**
 * Logosuche gegen einen lokalen HTTPS-Server mit eigenem Zertifikat. Die Namensauflösung wird eingesetzt (alle
 * Testdomains zeigen auf 127.0.0.1, „intern.example“ auf eine private Adresse); als „öffentlich“ gilt in diesen Tests
 * nur 127.0.0.1 – alles andere prüft die echte Regel. Es findet kein Zugriff auf das Internet statt.
 */

const HOSTS = ["kunde.example", "www.kunde.example", "cdn.kunde.example", "umleitung.example", "kette.example", "svg.example", "gross.example", "langsam.example", "gzip.example", "riesig.example", "og.example", "klein.example", "zweite.example", "neu.example", "intern.example", "eingang.example"];

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
const routes = new Map<string, Handler>();
const hits: string[] = [];
let server: Server;
let ca: Buffer;
let port: number;
let f: Fixtures;

const png180 = solidPng(180, 180);
const png32 = solidPng(32, 32, [200, 30, 30]);
const send = (body: Buffer | string, type: string, extra: Record<string, string> = {}): Handler => (_req, res) => {
  res.writeHead(200, { "content-type": type, ...extra });
  res.end(body);
};
const redirect = (to: string, status = 301): Handler => (_req, res) => {
  res.writeHead(status, { location: to });
  res.end();
};
const page = (head: string) => send(`<!doctype html><html><head><title>Kunde</title>${head}</head><body>Willkommen</body></html>`, "text/html; charset=utf-8");

function options(extra: Partial<LogoSearchOptions> = {}): LogoSearchOptions {
  return {
    resolve: async (host) => (host === "intern.example" ? ["10.0.0.5"] : HOSTS.includes(host) ? ["127.0.0.1"] : []),
    isAllowedAddress: (ip) => ip === "127.0.0.1" || ip === "::ffff:127.0.0.1",
    port,
    ca,
    timeoutMs: 3_000,
    ...extra,
  };
}

beforeAll(async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "sd-logo-tls-"));
  const config = path.join(dir, "openssl.cnf");
  writeFileSync(config, `[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=kunde.example\n[ext]\nsubjectAltName=${HOSTS.map((h) => `DNS:${h}`).join(",")}\n`);
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2", "-keyout", path.join(dir, "key.pem"), "-out", path.join(dir, "cert.pem"), "-config", config], { stdio: "ignore" });
  ca = readFileSync(path.join(dir, "cert.pem"));
  server = createServer({ key: readFileSync(path.join(dir, "key.pem")), cert: ca }, (req, res) => {
    const host = (req.headers.host ?? "").replace(/:\d+$/, "");
    const key = `${host}${req.url}`;
    hits.push(key);
    const handler = routes.get(key);
    if (handler) handler(req, res);
    else {
      res.writeHead(404, { "content-type": "text/html" });
      res.end("<h1>Nicht gefunden</h1>");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(async () => {
  routes.clear();
  hits.length = 0;
  f = await seedFixtures();
});

describe("Logosuche über HTTPS (lokaler Testserver)", () => {
  it("findet das Apple-Touch-Icon der Startseite – auch nach Weiterleitung auf www", async () => {
    routes.set("kunde.example/", redirect("https://www.kunde.example/"));
    routes.set("www.kunde.example/", page('<link rel="icon" href="/fav32.png" sizes="32x32"><link rel="apple-touch-icon" href="/apple.png">'));
    routes.set("www.kunde.example/apple.png", send(png180, "image/png"));
    routes.set("www.kunde.example/fav32.png", send(png32, "image/png"));
    const found = await findLogoForDomain("kunde.example", options());
    expect(found).toMatchObject({ domain: "kunde.example", sourceUrl: "https://www.kunde.example/apple.png", image: { mime: "image/png", width: 180, height: 180 } });
    expect(found.data.equals(png180)).toBe(true);
    // Ein gutes Logo beendet die Suche: das kleinere Icon wird gar nicht erst geladen.
    expect(hits).toEqual(["kunde.example/", "www.kunde.example/", "www.kunde.example/apple.png"]);
  });

  it("verwendet ohne Icon-Angaben /favicon.ico und prüft den Inhalt statt des Content-Type", async () => {
    routes.set("svg.example/", page('<link rel="icon" href="/logo.png" sizes="192x192">'));
    // Behauptet PNG, ist aber SVG mit Skript – wird verworfen.
    routes.set("svg.example/logo.png", send('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', "image/png"));
    routes.set("svg.example/favicon.ico", send(png32, "text/html"));
    const found = await findLogoForDomain("svg.example", options());
    expect(found).toMatchObject({ sourceUrl: "https://svg.example/favicon.ico", image: { mime: "image/png", width: 32 } });
  });

  it("nimmt og:image nur, wenn es annähernd quadratisch ist", async () => {
    routes.set("og.example/", page('<meta property="og:image" content="https://og.example/social.png">'));
    routes.set("og.example/social.png", send(solidPng(600, 315), "image/png"));
    await expect(findLogoForDomain("og.example", options())).rejects.toThrow(/kein geeignetes Logo/);
    routes.set("og.example/social.png", send(solidPng(300, 300), "image/png"));
    expect((await findLogoForDomain("og.example", options())).sourceUrl).toBe("https://og.example/social.png");
  });

  it("lehnt zu große Bilder ab und liest von großen Seiten nur den Anfang", async () => {
    routes.set("gross.example/", page('<link rel="apple-touch-icon" href="/riesig.png">'));
    routes.set("gross.example/riesig.png", send(Buffer.concat([png180, Buffer.alloc(300 * 1024)]), "image/png"));
    await expect(findLogoForDomain("gross.example", options())).rejects.toThrow(/größer als 256 KB/);

    const head = '<!doctype html><html><head><link rel="apple-touch-icon" href="/apple.png">';
    routes.set("riesig.example/", send(head + "<!--" + "x".repeat(2 * 1024 * 1024) + "-->", "text/html"));
    routes.set("riesig.example/apple.png", send(png180, "image/png"));
    expect((await findLogoForDomain("riesig.example", options())).sourceUrl).toBe("https://riesig.example/apple.png");
  });

  it("entpackt gzip-kodierte Seiten", async () => {
    routes.set("gzip.example/", send(gzipSync('<html><head><link rel="apple-touch-icon" href="/a.png"></head></html>'), "text/html", { "content-encoding": "gzip" }));
    routes.set("gzip.example/a.png", send(png180, "image/png"));
    expect((await findLogoForDomain("gzip.example", options())).sourceUrl).toBe("https://gzip.example/a.png");
  });

  it("folgt höchstens drei Weiterleitungen und nie auf HTTP, andere Ports oder private Adressen", async () => {
    routes.set("kette.example/", redirect("https://kette.example/1"));
    routes.set("kette.example/1", redirect("https://kette.example/2"));
    routes.set("kette.example/2", redirect("https://kette.example/3"));
    routes.set("kette.example/3", redirect("https://kette.example/4"));
    await expect(findLogoForDomain("kette.example", options())).rejects.toThrow(/Zu viele Weiterleitungen/);

    for (const target of ["http://umleitung.example/", "https://umleitung.example:8443/", "https://127.0.0.1/", "https://intern.example/", "https://user:pw@kunde.example/"]) {
      routes.set("umleitung.example/", redirect(target, 302));
      await expect(findLogoForDomain("umleitung.example", options()), target).rejects.toThrow(LogoFetchError);
    }
    expect(hits.filter((h) => h.startsWith("intern.example"))).toEqual([]);
  });

  it("verbindet sich nie mit privaten Adressen – auch nicht ohne Testfreigabe für 127.0.0.1", async () => {
    await expect(findLogoForDomain("intern.example", options())).rejects.toThrow(/nicht öffentliche Adresse/);
    routes.set("kunde.example/", page(""));
    // Mit der echten Regel ist auch der Testserver (127.0.0.1) tabu.
    await expect(findLogoForDomain("kunde.example", { ...options(), isAllowedAddress: undefined })).rejects.toThrow(/nicht öffentliche Adresse/);
    // Ein Resolver, der private und öffentliche Adressen mischt: Es wird nur eine geprüfte Adresse verwendet.
    routes.set("kunde.example/favicon.ico", send(png32, "image/x-icon"));
    const mixed = await findLogoForDomain("kunde.example", { ...options(), resolve: async () => ["10.1.1.1", "169.254.169.254", "127.0.0.1"] });
    expect(mixed.sourceUrl).toBe("https://kunde.example/favicon.ico");
    expect(hits).toEqual(["kunde.example/", "kunde.example/favicon.ico"]);
  });

  it("bricht nach der Gesamtfrist ab", async () => {
    routes.set("langsam.example/", () => undefined); // antwortet nie
    const started = Date.now();
    await expect(findLogoForDomain("langsam.example", options({ timeoutMs: 600 }))).rejects.toThrow(/Zeitüberschreitung/);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("lehnt ungültige Zertifikate ab", async () => {
    routes.set("kunde.example/", page('<link rel="apple-touch-icon" href="/apple.png">'));
    await expect(findLogoForDomain("kunde.example", { ...options(), ca: undefined })).rejects.toThrow(/Zertifikat/);
  });
});

describe("Kundenlogo: Worker, Hochladen, Entfernen", () => {
  const setDomains = (id: string, domains: string[]) => updateOrganization(f.adminCtx, id, { domains });

  it("sucht nach dem Hinzufügen einer Domain im Worker, speichert die Datei und zeigt sie in Ticket und Kunde", async () => {
    routes.set("kunde.example/", page('<link rel="apple-touch-icon" href="/apple.png">'));
    routes.set("kunde.example/apple.png", send(png180, "image/png"));
    await setDomains(f.orgA.id, ["kunde.example", "gmail.com"]);
    expect((await prisma.organization.findUniqueOrThrow({ where: { id: f.orgA.id } })).logoFetchRequestedAt).not.toBeNull();
    // orgB hat keine Domain und wird nicht angefasst.
    expect(await processLogoQueue(new Date(), options())).toEqual({ found: 1, failed: 0 });

    const org = await prisma.organization.findUniqueOrThrow({ where: { id: f.orgA.id } });
    expect(org).toMatchObject({ logoSource: "FETCHED", logoMimeType: "image/png", logoDomain: "kunde.example", logoSourceUrl: "https://kunde.example/apple.png", logoFetchRequestedAt: null, logoError: null, logoSizeBytes: png180.length });
    expect(org.logoStorageKey).toMatch(new RegExp(`^logos/${f.orgA.id}/`));
    const file = await getOrganizationLogoFile(f.agentCtx, f.orgA.id);
    expect(Buffer.from(await new Response(file.stream).arrayBuffer()).equals(png180)).toBe(true);

    const detail = await getOrganization(f.agentCtx, f.orgA.id);
    expect(detail.logo).toMatchObject({ source: "FETCHED", format: "PNG", domain: "kunde.example", autoFetch: true, pending: false, error: null, searchDomains: ["kunde.example"] });
    expect(detail.logo.url).toBe(`/api/v1/organizations/${f.orgA.id}/logo?v=${org.logoSha256!.slice(0, 16)}`);
    const ticket = await createTicket(f.agentCtx, { organizationId: f.orgA.id, subject: "Logo im Ticket", descriptionHtml: "<p>x</p>", priority: "NORMAL", channel: "MANUAL", tags: [] });
    expect((await getTicket(f.agentCtx, ticket.id)).organization.logoUrl).toBe(detail.logo.url);
    expect((await listTickets(f.agentCtx, { filter: {} })).items[0]!.organization.logoUrl).toBe(detail.logo.url);

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "organization.logo_fetch", entityId: f.orgA.id } });
    expect(audit).toMatchObject({ actorType: "WORKER", metadata: { found: true, domain: "kunde.example", sourceUrl: "https://kunde.example/apple.png" } });
    // Erledigt: Der nächste Lauf ruft nichts ab.
    hits.length = 0;
    expect(await processLogoQueue(new Date(), options())).toEqual({ found: 0, failed: 0 });
    expect(hits).toEqual([]);
  });

  it("merkt sich Fehlschläge und versucht es frühestens nach 7 Tagen erneut – nie bei jedem Aufruf", async () => {
    routes.set("kunde.example/", page(""));
    await prisma.organization.update({ where: { id: f.orgA.id }, data: { domains: ["kunde.example"] } });
    const day0 = new Date("2026-10-15T08:00:00Z");
    expect(await processLogoQueue(day0, options())).toEqual({ found: 0, failed: 1 });
    let org = await prisma.organization.findUniqueOrThrow({ where: { id: f.orgA.id } });
    expect(org.logoCheckedAt?.toISOString()).toBe(day0.toISOString());
    expect(org.logoError).toMatch(/kein geeignetes Logo|HTTP 404/);
    expect((await getOrganization(f.adminCtx, f.orgA.id)).logo).toMatchObject({ url: null, error: org.logoError });

    hits.length = 0;
    await getOrganization(f.adminCtx, f.orgA.id);
    expect(await processLogoQueue(new Date(day0.getTime() + 6 * 86_400_000), options())).toEqual({ found: 0, failed: 0 });
    expect(hits).toEqual([]);

    routes.set("kunde.example/favicon.ico", send(png32, "image/x-icon"));
    expect(await processLogoQueue(new Date(day0.getTime() + 8 * 86_400_000), options())).toEqual({ found: 1, failed: 0 });
    org = await prisma.organization.findUniqueOrThrow({ where: { id: f.orgA.id } });
    expect(org).toMatchObject({ logoSourceUrl: "https://kunde.example/favicon.ico", logoError: null });
  });

  it("Hochladen: gleiche Prüfung wie die Suche; ein hochgeladenes Logo ersetzt die Suche nie automatisch", async () => {
    await expect(uploadOrganizationLogo(f.agentCtx, f.orgA.id, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).rejects.toThrow(ValidationError);
    await expect(uploadOrganizationLogo(f.agentCtx, f.orgA.id, solidPng(8, 8))).rejects.toThrow(/zu klein/);
    await expect(uploadOrganizationLogo(f.agentCtx, f.orgA.id, Buffer.concat([png180, Buffer.alloc(260 * 1024)]))).rejects.toThrow(/256 KB/);
    // Kundentrennung: fremder Kunde wie nicht vorhanden.
    await expect(uploadOrganizationLogo(f.restrictedCtx, f.orgB.id, png180)).rejects.toThrow(NotFoundError);
    await expect(getOrganizationLogoFile(f.restrictedCtx, f.orgB.id)).rejects.toThrow(NotFoundError);

    const state = await uploadOrganizationLogo(f.restrictedCtx, f.orgA.id, png32);
    expect(state).toMatchObject({ source: "UPLOADED", format: "PNG", sizeBytes: png32.length });
    const firstKey = (await prisma.organization.findUniqueOrThrow({ where: { id: f.orgA.id } })).logoStorageKey!;
    await uploadOrganizationLogo(f.agentCtx, f.orgA.id, png180);
    const org = await prisma.organization.findUniqueOrThrow({ where: { id: f.orgA.id } });
    // Die alte Datei ist aus der Ablage entfernt.
    expect(await storage().exists(firstKey)).toBe(false);
    expect(await storage().exists(org.logoStorageKey!)).toBe(true);

    // Neue Domain: keine automatische Suche, solange das hochgeladene Logo gilt.
    routes.set("kunde.example/", page('<link rel="apple-touch-icon" href="/apple.png">'));
    await setDomains(f.orgA.id, ["kunde.example"]);
    expect(await processLogoQueue(new Date(), options())).toEqual({ found: 0, failed: 0 });
    expect(hits).toEqual([]);
    expect(await prisma.auditLog.count({ where: { action: "organization.logo_upload", entityId: f.orgA.id } })).toBe(2);
  });

  it("Entfernen schaltet die automatische Suche ab; „Logo neu suchen“ schaltet sie wieder ein", async () => {
    routes.set("kunde.example/", page('<link rel="apple-touch-icon" href="/apple.png">'));
    routes.set("kunde.example/apple.png", send(png180, "image/png"));
    await prisma.organization.update({ where: { id: f.orgA.id }, data: { domains: ["kunde.example"] } });
    await processLogoQueue(new Date(), options());
    const key = (await prisma.organization.findUniqueOrThrow({ where: { id: f.orgA.id } })).logoStorageKey!;

    const removed = await removeOrganizationLogo(f.agentCtx, f.orgA.id);
    expect(removed).toMatchObject({ url: null, autoFetch: false });
    expect(await storage().exists(key)).toBe(false);
    // Weder Nachholen noch eine neue Domain lösen die Suche aus.
    await setDomains(f.orgA.id, ["kunde.example", "zweite.example"]);
    hits.length = 0;
    expect(await processLogoQueue(new Date(Date.now() + 30 * 86_400_000), options())).toEqual({ found: 0, failed: 0 });
    expect(hits).toEqual([]);

    const searched = await searchOrganizationLogo(f.agentCtx, f.orgA.id, new Date(), options());
    expect(searched).toMatchObject({ found: true, reason: null, logo: { source: "FETCHED", autoFetch: true } });
    routes.clear();
    const failed = await searchOrganizationLogo(f.agentCtx, f.orgA.id, new Date(), options());
    // Ohne Fund bleibt das vorhandene Logo; der Grund wird gemeldet und vermerkt.
    expect(failed.found).toBe(false);
    expect(failed.reason).toMatch(/kunde\.example/);
    expect(failed.logo.url).not.toBeNull();
    const actions = await prisma.auditLog.findMany({ where: { entityId: f.orgA.id, action: { startsWith: "organization.logo" } }, orderBy: { at: "asc" }, select: { action: true, actorType: true } });
    expect(actions).toEqual([
      { action: "organization.logo_fetch", actorType: "WORKER" },
      { action: "organization.logo_remove", actorType: "USER" },
      { action: "organization.logo_fetch", actorType: "USER" },
      { action: "organization.logo_fetch", actorType: "USER" },
    ]);
  });

  it("Ohne Anmeldung keine Änderung; die Logosuche lässt sich für die Installation abschalten", async () => {
    await expect(removeOrganizationLogo({ ...f.agentCtx, user: null }, f.orgA.id)).rejects.toThrow(/Nicht angemeldet/);
    await expect(removeOrganizationLogo(f.restrictedCtx, f.orgB.id)).rejects.toThrow(NotFoundError);
    const old = process.env.LOGO_FETCH_ENABLED;
    process.env.LOGO_FETCH_ENABLED = "false";
    resetEnvCache();
    try {
      await expect(searchOrganizationLogo(f.agentCtx, f.orgA.id, new Date(), options())).rejects.toThrow(ConflictError);
      await prisma.organization.update({ where: { id: f.orgA.id }, data: { domains: ["kunde.example"], logoFetchRequestedAt: new Date() } });
      expect(await processLogoQueue(new Date(), options())).toEqual({ found: 0, failed: 0 });
      expect((await getOrganization(f.agentCtx, f.orgA.id)).logo.searchEnabled).toBe(false);
    } finally {
      if (old === undefined) delete process.env.LOGO_FETCH_ENABLED;
      else process.env.LOGO_FETCH_ENABLED = old;
      resetEnvCache();
    }
  });

  it("Neue Kunden mit Domain fordern die Suche an, ohne selbst etwas abzurufen", async () => {
    const created = await createOrganization(f.adminCtx, { name: "Neu GmbH", domains: ["neu.example"] });
    expect((await prisma.organization.findUniqueOrThrow({ where: { id: created.id } })).logoFetchRequestedAt).not.toBeNull();
    expect(hits).toEqual([]);
  });
});

describe("Kundenlogo: Auslieferung über die API", () => {
  async function call(route: (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>, user: { id: string }, id: string, init: { method?: string; body?: FormData; url?: string; headers?: Record<string, string> } = {}) {
    const { token } = await createSession({ userId: user.id, authMethod: "DEV" });
    const req = new NextRequest(init.url ?? `http://localhost:3000/api/v1/organizations/${id}/logo`, {
      method: init.method ?? "GET",
      headers: { cookie: `${SESSION_COOKIE}=${token}`, origin: "http://localhost:3000", ...init.headers },
      body: init.body,
    });
    return route(req, { params: Promise.resolve({ id }) });
  }

  it("liefert das Logo mit festem Typ, nosniff, strikter CSP und Cache-Angaben", async () => {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(png180)], "logo.svg", { type: "image/svg+xml" }));
    const uploaded = await call(logoUploadRoute, f.agent, f.orgA.id, { method: "POST", body: form });
    expect(uploaded.status).toBe(200);
    const url = ((await uploaded.json()) as { url: string }).url;

    const res = await call(logoRoute, f.agent, f.orgA.id, { url: `http://localhost:3000${url}` });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(res.headers.get("cache-control")).toBe("private, max-age=604800, immutable");
    expect(Buffer.from(await res.arrayBuffer()).equals(png180)).toBe(true);
    const cached = await call(logoRoute, f.agent, f.orgA.id, { headers: { "if-none-match": res.headers.get("etag")! } });
    expect(cached.status).toBe(304);

    // Fremder Kunde: 404; SVG-Upload: 400; zu groß: 413.
    expect((await call(logoRoute, f.restricted, f.orgB.id)).status).toBe(404);
    const svg = new FormData();
    svg.set("file", new File(['<svg xmlns="http://www.w3.org/2000/svg"/>'], "logo.png", { type: "image/png" }));
    expect((await call(logoUploadRoute, f.agent, f.orgA.id, { method: "POST", body: svg })).status).toBe(400);
    const big = new FormData();
    big.set("file", new File([new Uint8Array(400 * 1024)], "gross.png"));
    const tooLarge = await call(logoUploadRoute, f.agent, f.orgA.id, { method: "POST", body: big });
    expect(tooLarge.status).toBe(413);
    expect(((await tooLarge.json()) as { error: { message: string } }).error.message).toBe("Das Logo darf höchstens 256 KB groß sein.");

    expect((await call(logoDeleteRoute, f.agent, f.orgA.id, { method: "DELETE" })).status).toBe(200);
    expect((await call(logoRoute, f.agent, f.orgA.id)).status).toBe(404);
  });
});
