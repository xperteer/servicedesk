import { NextResponse, type NextRequest } from "next/server";
import { configuredPortalHostname, PORTAL_SESSION_COOKIE, PORTAL_SESSION_COOKIE_SECURE, routePage } from "@/lib/portal-host";

const SESSION_COOKIE = "sd_session";

function contentSecurityPolicy(nonce: string, portal: boolean): string {
  const dev = process.env.NODE_ENV !== "production";
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    // Inline-Styles werden von Editor und UI-Bibliotheken gesetzt; Skripte bleiben strikt.
    "style-src 'self' 'unsafe-inline'",
    // Das Portal zeigt nur Bilder des eigenen Servers (Marke, Anhänge) – keine data:- oder blob:-Adressen.
    portal ? "img-src 'self'" : "img-src 'self' blob: data:",
    "font-src 'self'",
    `connect-src 'self'${dev ? " ws:" : ""}`,
    "object-src 'none'",
    portal ? "base-uri 'none'" : "base-uri 'self'",
    "form-action 'self'",
    // Service Worker nur für Web Push (public/sw.js) und das Web-App-Manifest – beide vom eigenen Server.
    "worker-src 'self'",
    "manifest-src 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/**
 * Läuft vor jedem Seitenaufruf (nicht für API und statische Dateien):
 *  1. trennt Arbeitsbereich und Kundenportal nach Host (src/lib/portal-host.ts): Auf dem Host des Portals wird jeder
 *     Pfad auf die Seiten unter /portal umgeschrieben; der Arbeitsbereich ist dort nicht erreichbar – und das Portal
 *     nicht auf dem Host des Arbeitsbereichs (außer ohne PORTAL_HOSTNAME, zum Entwickeln und Testen);
 *  2. setzt eine strikte Content-Security-Policy mit Nonce – eingebettete Skripte ohne Nonce werden vom Browser nicht
 *     ausgeführt (zweite Verteidigungslinie neben der HTML-Bereinigung);
 *  3. leitet Aufrufe ohne Sitzungscookie zur jeweiligen Anmeldung um und merkt sich das Ziel.
 * Die eigentliche Prüfung der Sitzung erfolgt serverseitig im Layout und in jeder API-Route. API-Routen prüfen den Host
 * selbst (src/lib/api.ts, src/modules/portal/api.ts) – der Proxy würde sonst große Uploads im Speicher puffern.
 */
export function proxy(req: NextRequest) {
  const portalHostname = configuredPortalHostname();
  const route = routePage({ host: req.headers.get("host"), pathname: req.nextUrl.pathname, portalHostname });
  const nonce = btoa(crypto.randomUUID());

  if (route.kind === "not_found") {
    // Ein Pfad, den es nicht gibt: Next liefert die Seite „nicht gefunden“ mit Status 404.
    return NextResponse.rewrite(new URL("/_nicht-vorhanden", req.url));
  }

  if (route.kind === "portal") {
    const prefix = portalHostname ? "" : "/portal";
    const loginPath = `${prefix}/anmelden`;
    // Ohne Sitzung erreichbar: die Anmeldung (auch der Anmeldelink aus der E-Mail) und die Zufriedenheitsumfrage.
    const isLogin = route.path === "/portal/anmelden" || route.path === "/portal/anmelden/link" || route.path.startsWith("/portal/umfrage/");
    const hasSession = req.cookies.has(PORTAL_SESSION_COOKIE) || req.cookies.has(PORTAL_SESSION_COOKIE_SECURE);
    if (!isLogin && !hasSession) {
      const url = req.nextUrl.clone();
      const returnTo = `${url.pathname}${url.search}`;
      url.pathname = loginPath;
      url.search = returnTo === (prefix || "/") ? "" : `?returnTo=${encodeURIComponent(returnTo)}`;
      return NextResponse.redirect(url);
    }
    const csp = contentSecurityPolicy(nonce, true);
    const requestHeaders = new Headers(req.headers);
    requestHeaders.set("x-nonce", nonce);
    requestHeaders.set("content-security-policy", csp);
    const res = portalHostname
      ? NextResponse.rewrite(new URL(`${route.path}${req.nextUrl.search}`, req.url), { request: { headers: requestHeaders } })
      : NextResponse.next({ request: { headers: requestHeaders } });
    res.headers.set("content-security-policy", csp);
    // Portal: Adressen können Token tragen (Anmeldelink, Umfrage) – nie als Referrer weitergeben; Seiten nicht speichern.
    res.headers.set("referrer-policy", "no-referrer");
    res.headers.set("cache-control", "private, no-store");
    res.headers.set("x-robots-tag", "noindex, nofollow");
    return res;
  }

  const isLogin = req.nextUrl.pathname === "/login";
  if (!isLogin && !req.cookies.has(SESSION_COOKIE)) {
    const url = req.nextUrl.clone();
    const returnTo = `${url.pathname}${url.search}`;
    url.pathname = "/login";
    url.search = returnTo === "/" ? "" : `?returnTo=${encodeURIComponent(returnTo)}`;
    return NextResponse.redirect(url);
  }

  const csp = contentSecurityPolicy(nonce, false);
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("content-security-policy", csp);
  const res = NextResponse.next({ request: { headers: requestHeaders } });
  res.headers.set("content-security-policy", csp);
  return res;
}

export const config = {
  // Alles außer API, Next-internen Pfaden und statischen Dateien – auch Prefetch-Anfragen, damit sie auf dem Host des
  // Portals dieselbe Umschreibung erfahren wie der eigentliche Seitenaufruf.
  // Das Web-App-Manifest lädt der Browser ohne Cookies – es darf nicht zur Anmeldung umgeleitet werden; ebenso der
  // Service Worker für Web Push (sw.js), dessen Aktualisierung der Browser selbständig prüft.
  matcher: ["/((?!api/|_next/|favicon.ico|sw\\.js$|.*\\.(?:png|svg|ico|txt|woff2|webp|webmanifest)$).*)"],
};
