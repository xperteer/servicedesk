import { NextResponse, type NextRequest } from "next/server";

const SESSION_COOKIE = "sd_session";

/**
 * Läuft vor jedem Seitenaufruf (nicht für API und statische Dateien):
 *  1. setzt eine strikte Content-Security-Policy mit Nonce – eingebettete Skripte ohne Nonce
 *     werden vom Browser nicht ausgeführt (zweite Verteidigungslinie neben der HTML-Bereinigung);
 *  2. leitet Aufrufe ohne Sitzungscookie zur Anmeldung um und merkt sich das Ziel.
 * Die eigentliche Prüfung der Sitzung erfolgt serverseitig im Layout und in jeder API-Route.
 */
export function proxy(req: NextRequest) {
  const isLogin = req.nextUrl.pathname === "/login";
  if (!isLogin && !req.cookies.has(SESSION_COOKIE)) {
    const url = req.nextUrl.clone();
    const returnTo = `${url.pathname}${url.search}`;
    url.pathname = "/login";
    url.search = returnTo === "/" ? "" : `?returnTo=${encodeURIComponent(returnTo)}`;
    return NextResponse.redirect(url);
  }

  const nonce = btoa(crypto.randomUUID());
  const dev = process.env.NODE_ENV !== "production";
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    // Inline-Styles werden von Editor und UI-Bibliotheken gesetzt; Skripte bleiben strikt.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self'",
    `connect-src 'self'${dev ? " ws:" : ""}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");

  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("content-security-policy", csp);
  const res = NextResponse.next({ request: { headers: requestHeaders } });
  res.headers.set("content-security-policy", csp);
  return res;
}

export const config = {
  // Alles außer API, Next-internen Pfaden und statischen Dateien.
  matcher: [{ source: "/((?!api/|_next/|favicon.ico|icon.svg|.*\\.(?:png|svg|ico|txt|woff2)$).*)", missing: [{ type: "header", key: "next-router-prefetch" }] }],
};
