import { describe, expect, it } from "vitest";
import { parseEnv } from "@/lib/env";
import { portalMessageHtml } from "@/lib/html";
import { portalStatus, PORTAL_STATUS_LABEL } from "@/lib/labels";
import { apiAllowed, hostnameOf, isPortalHost, portalHref, routePage } from "@/lib/portal-host";
import { RateLimiter } from "@/lib/rate-limit";
import { contactTicketWhere } from "@/modules/tickets/service";
import { CONSUMER_TENANT_ID, PortalLoginDenied, safePortalReturnTo, validatePortalClaims } from "./entra";

const TID = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";
const OID = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";
const claims = (extra: Record<string, unknown> = {}) => ({ tid: TID, oid: OID, iss: `https://login.microsoftonline.com/${TID}/v2.0`, preferred_username: "Anna@Alpha.Example", name: "Anna Albrecht", ...extra });

describe("Kundenportal: Trennung nach Host", () => {
  const portalHostname = "support.xperteer.example";

  it("liest den Hostnamen ohne Port und unabhängig von der Schreibweise", () => {
    expect(hostnameOf("Support.Xperteer.Example:443")).toBe("support.xperteer.example");
    expect(hostnameOf("[::1]:3000")).toBe("[::1]");
    expect(hostnameOf(null)).toBe("");
    expect(isPortalHost("support.xperteer.example", portalHostname)).toBe(true);
    expect(isPortalHost("servicedesk.xperteer.example", portalHostname)).toBe(false);
    expect(isPortalHost("support.xperteer.example", null)).toBe(false);
  });

  it("schreibt auf dem Host des Portals jede Seite auf /portal um – der Arbeitsbereich ist dort nicht erreichbar", () => {
    expect(routePage({ host: "support.xperteer.example", pathname: "/", portalHostname })).toEqual({ kind: "portal", path: "/portal" });
    expect(routePage({ host: "support.xperteer.example", pathname: "/tickets/1042", portalHostname })).toEqual({ kind: "portal", path: "/portal/tickets/1042" });
    // Pfade des Arbeitsbereichs landen im Portal (dort gibt es sie nicht → 404), nie im Arbeitsbereich.
    expect(routePage({ host: "support.xperteer.example", pathname: "/admin/users", portalHostname })).toEqual({ kind: "portal", path: "/portal/admin/users" });
    expect(routePage({ host: "support.xperteer.example", pathname: "/login", portalHostname }).kind).toBe("portal");
  });

  it("liefert das Portal nicht auf dem Host des Arbeitsbereichs – außer ohne eigenen Host (Entwicklung)", () => {
    expect(routePage({ host: "servicedesk.xperteer.example", pathname: "/portal", portalHostname })).toEqual({ kind: "not_found" });
    expect(routePage({ host: "servicedesk.xperteer.example", pathname: "/portal/tickets/1", portalHostname })).toEqual({ kind: "not_found" });
    expect(routePage({ host: "servicedesk.xperteer.example", pathname: "/tickets", portalHostname })).toEqual({ kind: "staff" });
    expect(routePage({ host: "servicedesk.xperteer.example", pathname: "/portalx", portalHostname })).toEqual({ kind: "staff" });
    expect(routePage({ host: "localhost:3000", pathname: "/portal/tickets/1", portalHostname: null })).toEqual({ kind: "portal", path: "/portal/tickets/1" });
  });

  it("lässt API-Routen nur auf dem passenden Host antworten", () => {
    expect(apiAllowed({ host: "support.xperteer.example", pathname: "/api/portal/tickets", portalHostname })).toBe(true);
    expect(apiAllowed({ host: "support.xperteer.example", pathname: "/api/v1/tickets", portalHostname })).toBe(false);
    expect(apiAllowed({ host: "support.xperteer.example", pathname: "/api/auth/dev-login", portalHostname })).toBe(false);
    expect(apiAllowed({ host: "servicedesk.xperteer.example", pathname: "/api/portal/tickets", portalHostname })).toBe(false);
    expect(apiAllowed({ host: "servicedesk.xperteer.example", pathname: "/api/v1/tickets", portalHostname })).toBe(true);
    expect(apiAllowed({ host: "localhost:3000", pathname: "/api/portal/me", portalHostname: null })).toBe(true);
  });

  it("bildet Pfade aus Sicht des Browsers", () => {
    expect(portalHref("/", "")).toBe("/");
    expect(portalHref("/tickets/1", "")).toBe("/tickets/1");
    expect(portalHref("/", "/portal")).toBe("/portal");
    expect(portalHref("wissen", "/portal")).toBe("/portal/wissen");
  });

  it("lässt als Rücksprungziel nur Seiten des Portals zu", () => {
    expect(safePortalReturnTo("/tickets/1042", "")).toBe("/tickets/1042");
    expect(safePortalReturnTo("//boese.example/x", "")).toBe("/");
    expect(safePortalReturnTo("/\t/boese.example", "")).toBe("/");
    expect(safePortalReturnTo("https://boese.example", "")).toBe("/");
    expect(safePortalReturnTo("/api/portal/tickets", "")).toBe("/");
    expect(safePortalReturnTo("/anmelden", "")).toBe("/");
    expect(safePortalReturnTo("/tickets", "/portal")).toBe("/portal");
    expect(safePortalReturnTo("/portal/tickets/1?x=1", "/portal")).toBe("/portal/tickets/1?x=1");
  });
});

describe("Kundenportal: Anmeldung mehrerer Mandanten", () => {
  it("übernimmt Mandant, Objekt-ID und Anmeldenamen (klein geschrieben)", () => {
    expect(validatePortalClaims(claims())).toEqual({ tenantId: TID, objectId: OID, email: "anna@alpha.example", name: "Anna Albrecht" });
  });

  it("prüft den Aussteller gegen den Mandanten des Tokens", () => {
    for (const iss of [`https://login.microsoftonline.com/{tenantid}/v2.0`, `https://login.microsoftonline.com/${OID}/v2.0`, "https://login.microsoftonline.com/common/v2.0", `https://sts.windows.net/${TID}/`, undefined]) {
      expect(() => validatePortalClaims(claims({ iss })), String(iss)).toThrow(PortalLoginDenied);
    }
    expect(() => validatePortalClaims(claims({ tid: "kein-mandant" }))).toThrow(/Mandanten/);
  });

  it("lehnt private Microsoft-Konten ab", () => {
    let error: unknown;
    try {
      validatePortalClaims(claims({ tid: CONSUMER_TENANT_ID, iss: `https://login.microsoftonline.com/${CONSUMER_TENANT_ID}/v2.0` }));
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(PortalLoginDenied);
    expect((error as PortalLoginDenied).reason).toBe("personal_account");
  });

  it("verlangt Objekt-ID und eine E-Mail-Adresse; Gastkonten-Namen zählen nicht", () => {
    expect(() => validatePortalClaims(claims({ oid: undefined }))).toThrow(/Objekt-ID/);
    expect(() => validatePortalClaims(claims({ preferred_username: undefined, email: undefined }))).toThrow(/E-Mail/);
    expect(validatePortalClaims(claims({ preferred_username: "anna_alpha.example#EXT#@xperteer.onmicrosoft.com", email: "anna@alpha.example" })).email).toBe("anna@alpha.example");
    expect(validatePortalClaims(claims({ preferred_username: "kein-name", email: "Anna@Alpha.Example" })).email).toBe("anna@alpha.example");
  });
});

describe("Kundenportal: Sichtbarkeit", () => {
  const contact = { id: "c1", organizationId: "o1", name: "Anna", email: "anna@alpha.example", seesAllCompanyTickets: false };

  it("zeigt eigene Tickets (auch zusammengeführte Ziele) ohne Papierkorb – oder alle der Firma", () => {
    expect(contactTicketWhere(contact)).toEqual({ organizationId: "o1", deletedAt: null, OR: [{ contactId: "c1" }, { mergedFrom: { some: { contactId: "c1" } } }] });
    expect(contactTicketWhere({ ...contact, seesAllCompanyTickets: true })).toEqual({ organizationId: "o1", deletedAt: null });
  });

  it("übersetzt interne Status in die Sprache des Kunden", () => {
    expect(portalStatus("NEW")).toBe("received");
    expect(portalStatus("WAITING_THIRD_PARTY")).toBe("in_progress");
    expect(portalStatus("ON_HOLD")).toBe("in_progress");
    expect(portalStatus("PENDING")).toBe("waiting_for_you");
    expect(PORTAL_STATUS_LABEL[portalStatus("CLOSED")]).toBe("Abgeschlossen");
  });

  it("zeigt eingebettete Bilder nur aus sichtbaren Anhängen – über die Route des Portals", () => {
    const html = '<p>Siehe <img src="/api/v1/attachments/sichtbar?inline=1" alt="Fehler"> und <img src="/api/v1/attachments/intern?inline=1" alt="Notiz"></p>';
    const out = portalMessageHtml(html, new Set(["sichtbar"]));
    expect(out).toContain('src="/api/portal/attachments/sichtbar?inline=1"');
    expect(out).not.toContain("/api/v1/");
    expect(out).toContain("[Bild: Notiz]");
    expect(portalMessageHtml('<img src="https://boese.example/x.png"><script>alert(1)</script>', new Set())).not.toMatch(/boese|script/);
  });
});

describe("Kundenportal: Ratenbegrenzung", () => {
  it("lässt im Fenster nur die erlaubte Zahl von Versuchen zu", () => {
    const limiter = new RateLimiter(3, 1000);
    expect([1, 2, 3, 4].map(() => limiter.take("ip", 0))).toEqual([true, true, true, false]);
    expect(limiter.take("andere-ip", 0)).toBe(true);
    expect(limiter.take("ip", 1001)).toBe(true);
  });

  it("begrenzt die Zahl der gemerkten Schlüssel", () => {
    const limiter = new RateLimiter(1, 1000, 2);
    limiter.take("a", 0);
    limiter.take("b", 0);
    limiter.take("c", 0);
    expect(limiter.take("a", 0)).toBe(true); // „a“ wurde verdrängt
  });
});

describe("Kundenportal: Konfiguration", () => {
  const prod = { DATABASE_URL: "postgresql://x", NODE_ENV: "production", APP_URL: "https://servicedesk.xperteer.example", ENTRA_TENANT_ID: "t", ENTRA_CLIENT_ID: "c", ENTRA_CLIENT_SECRET: "s" };

  it("ohne eigenen Host: Portal unter /portal der Anwendung", () => {
    const e = parseEnv(prod);
    expect(e.portal).toMatchObject({ hostname: null, pathPrefix: "/portal", origin: "https://servicedesk.xperteer.example", redirectUri: "https://servicedesk.xperteer.example/api/portal/auth/callback", entraConfigured: false });
  });

  it("mit eigenem Host: immer HTTPS, eigene Umleitungs-URI; App-Registrierung ist Pflicht", () => {
    const e = parseEnv({ ...prod, PORTAL_HOSTNAME: "Support.Xperteer.Example", PORTAL_ENTRA_CLIENT_ID: "p", PORTAL_ENTRA_CLIENT_SECRET: "q" });
    expect(e.portal).toMatchObject({ hostname: "support.xperteer.example", pathPrefix: "", origin: "https://support.xperteer.example", redirectUri: "https://support.xperteer.example/api/portal/auth/callback", entraConfigured: true });
    expect(() => parseEnv({ ...prod, PORTAL_HOSTNAME: "support.xperteer.example" })).toThrow(/PORTAL_ENTRA_CLIENT_ID/);
    expect(() => parseEnv({ ...prod, PORTAL_HOSTNAME: "servicedesk.xperteer.example", PORTAL_ENTRA_CLIENT_ID: "p", PORTAL_ENTRA_CLIENT_SECRET: "q" })).toThrow(/unterscheiden/);
    expect(() => parseEnv({ ...prod, PORTAL_HOSTNAME: "https://support.xperteer.example" })).toThrow(/Hostname/);
    expect(() => parseEnv({ ...prod, PORTAL_ENTRA_CLIENT_ID: "p" })).toThrow(/gemeinsam/);
  });

  it("außerhalb der Produktion folgen Schema und Port APP_URL; die Entwicklungs-Anmeldung nur mit Portal auf localhost", () => {
    const e = parseEnv({ DATABASE_URL: "postgresql://x", APP_URL: "http://127.0.0.1:3200", PORTAL_HOSTNAME: "portal.localhost" });
    expect(e.portal.origin).toBe("http://portal.localhost:3200");
    const build = { DATABASE_URL: "postgresql://x", NODE_ENV: "production", APP_ENV: "test", APP_URL: "http://127.0.0.1:3200", AUTH_DEV_LOGIN: "true" };
    expect(parseEnv({ ...build, PORTAL_HOSTNAME: "portal.localhost" }).devLoginEnabled).toBe(true);
    expect(() => parseEnv({ ...build, PORTAL_HOSTNAME: "support.xperteer.example" })).toThrow(/PORTAL_HOSTNAME/);
  });
});
