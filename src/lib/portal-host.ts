/**
 * Trennung von Arbeitsbereich und Kundenportal nach Host (docs/PORTAL.md, Abschnitt „Eigener Host“).
 *
 * Reine Funktionen ohne Abhängigkeiten – sie laufen im Proxy (src/proxy.ts), in den API-Wrappern und in den Layouts.
 * Maßgeblich ist der Host-Header der Anfrage. Im Betrieb setzt ihn der eigene Webserver (Caddy leitet nur die
 * konfigurierten Namen an die Anwendung weiter, die selbst nur auf 127.0.0.1 lauscht).
 *
 *  - Mit PORTAL_HOSTNAME: Auf diesem Host gibt es nur das Portal (Seiten intern unter /portal, API unter /api/portal);
 *    auf jedem anderen Host gibt es das Portal nicht.
 *  - Ohne PORTAL_HOSTNAME (Entwicklung, Tests): Das Portal liegt unter /portal bzw. /api/portal neben dem Arbeitsbereich.
 */

/** Cookie der Portal-Sitzung. Unter HTTPS mit dem Präfix „__Host-“: nur für genau diesen Host, Pfad „/“, nur über HTTPS. */
export const PORTAL_SESSION_COOKIE = "sd_portal";
export const PORTAL_SESSION_COOKIE_SECURE = "__Host-sd_portal";

/** Interner Pfad der Portalseiten (App Router: src/app/portal). */
export const PORTAL_INTERNAL_PREFIX = "/portal";

/** Hostname ohne Port, klein geschrieben („Support.Example.com:443“ → „support.example.com“, „[::1]:3000“ → „[::1]“). */
export function hostnameOf(hostHeader: string | null | undefined): string {
  const value = (hostHeader ?? "").trim().toLowerCase();
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    return end > 0 ? value.slice(0, end + 1) : value;
  }
  const colon = value.indexOf(":");
  return colon >= 0 ? value.slice(0, colon) : value;
}

/** Konfigurierter Host des Portals (PORTAL_HOSTNAME) oder null. */
export function configuredPortalHostname(source: Record<string, string | undefined> = process.env): string | null {
  const value = source.PORTAL_HOSTNAME?.trim().toLowerCase();
  return value ? value : null;
}

/** Kommt die Anfrage über den Host des Portals? (Ohne PORTAL_HOSTNAME: nie.) */
export function isPortalHost(hostHeader: string | null | undefined, portalHostname: string | null): boolean {
  return portalHostname !== null && hostnameOf(hostHeader) === portalHostname;
}

function isUnder(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export type PageRoute =
  /** Seite des Portals; `path` ist der interne Pfad (unter /portal). */
  | { kind: "portal"; path: string }
  | { kind: "staff" }
  | { kind: "not_found" };

/** Entscheidet für einen Seitenaufruf (keine API), was ausgeliefert wird. */
export function routePage(input: { host: string | null | undefined; pathname: string; portalHostname: string | null }): PageRoute {
  if (isPortalHost(input.host, input.portalHostname)) {
    // Auf dem Host des Portals ist jeder Pfad ein Pfad des Portals – Seiten des Arbeitsbereichs gibt es dort nicht.
    return { kind: "portal", path: input.pathname === "/" ? PORTAL_INTERNAL_PREFIX : `${PORTAL_INTERNAL_PREFIX}${input.pathname}` };
  }
  if (isUnder(input.pathname, PORTAL_INTERNAL_PREFIX)) {
    // Mit eigenem Host ist das Portal unter dem Host des Arbeitsbereichs nicht erreichbar.
    return input.portalHostname ? { kind: "not_found" } : { kind: "portal", path: input.pathname };
  }
  return { kind: "staff" };
}

/** Darf eine API-Route unter diesem Host antworten? Portal-API nur auf dem Portal-Host (bzw. ohne eigenen Host), alle übrigen nie dort. */
export function apiAllowed(input: { host: string | null | undefined; pathname: string; portalHostname: string | null }): boolean {
  const portalApi = isUnder(input.pathname, "/api/portal");
  if (isPortalHost(input.host, input.portalHostname)) return portalApi;
  return portalApi ? input.portalHostname === null : true;
}

/** Pfad einer Portalseite aus Sicht des Browsers: auf dem eigenen Host ohne Präfix, sonst unter /portal. */
export function portalHref(path: string, pathPrefix: "" | "/portal"): string {
  const clean = path.startsWith("/") ? path : `/${path}`;
  if (!pathPrefix) return clean;
  return clean === "/" ? pathPrefix : `${pathPrefix}${clean}`;
}
