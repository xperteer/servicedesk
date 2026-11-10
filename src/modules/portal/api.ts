import type { NextRequest } from "next/server";
import { assertHostAllowed, clientIp, errorResponse, requestIdOf, toResponse } from "@/lib/api";
import { contactCtx, type Ctx, type PortalContact } from "@/lib/context";
import { env } from "@/lib/env";
import { ForbiddenError, UnauthorizedError } from "@/lib/errors";
import { PORTAL_LANG_COOKIE, resolvePortalLang } from "@/lib/i18n/portal";
import type { Lang } from "@/lib/language";
import { logger } from "@/lib/logger";
import { PORTAL_SESSION_COOKIE, PORTAL_SESSION_COOKIE_SECURE } from "@/lib/portal-host";
import { assertPortalRate } from "./rate-limits";
import { resolvePortalSession } from "./session";

type RouteParams = Record<string, string>;
export type PortalCtx = Ctx & { contact: PortalContact };
/** `language`: Sprache des Portals für diese Anfrage (Wahl im Portal, sonst die des Ansprechpartners). */
type PortalHandler<P extends RouteParams> = (args: { req: NextRequest; ctx: PortalCtx; organizationName: string; language: Lang; params: P }) => Promise<unknown>;
type PublicHandler<P extends RouteParams> = (args: { req: NextRequest; params: P; requestId: string; ip?: string }) => Promise<unknown>;

/**
 * Schutz vor Cross-Site-Anfragen im Portal – strenger als im Arbeitsbereich: Schreibende Anfragen müssen einen
 * `Origin`-Header tragen (jeder Browser sendet ihn), und er muss der Ursprung des Portals sein. In Entwicklung und Tests
 * zählt zusätzlich der Host der Anfrage.
 */
function assertPortalOrigin(req: NextRequest): void {
  if (req.method === "GET" || req.method === "HEAD") return;
  const origin = req.headers.get("origin");
  const e = env();
  const allowed = new Set([e.portal.origin]);
  if (e.APP_ENV !== "production") {
    const host = req.headers.get("host");
    if (host) {
      allowed.add(`http://${host}`);
      allowed.add(`https://${host}`);
    }
  }
  if (!origin || !allowed.has(origin)) throw new ForbiddenError("Anfrage von fremdem Ursprung abgelehnt.");
}

/** Token aus dem Cookie des Portals – nie das Cookie der Mitarbeiter. */
export function portalToken(req: NextRequest): string | undefined {
  return req.cookies.get(PORTAL_SESSION_COOKIE_SECURE)?.value ?? req.cookies.get(PORTAL_SESSION_COOKIE)?.value;
}

/** Wrapper für Routen des Portals mit Anmeldung: Host, Ursprung, Portal-Sitzung, einheitliche Fehler. */
export function portalApi<P extends RouteParams = RouteParams>(handler: PortalHandler<P>) {
  return async (req: NextRequest, route: { params: Promise<P> }): Promise<Response> => {
    const requestId = requestIdOf(req);
    let status = 500;
    try {
      assertHostAllowed(req);
      assertPortalOrigin(req);
      const session = await resolvePortalSession(portalToken(req));
      if (!session) throw new UnauthorizedError();
      const { organizationName, language: contactLanguage, ...contact } = session.contact;
      // Bremse je Ansprechpartner: Lesen großzügig, Schreiben enger (siehe rate-limits.ts).
      assertPortalRate(contact.id, req.method === "GET" || req.method === "HEAD" ? "read" : "write");
      const ctx = contactCtx(contact, { requestId, ip: clientIp(req) });
      const language = resolvePortalLang({ cookie: req.cookies.get(PORTAL_LANG_COOKIE)?.value, contact: contactLanguage });
      const res = toResponse(await handler({ req, ctx, organizationName, language, params: await route.params }), requestId);
      status = res.status;
      return res;
    } catch (err) {
      const res = errorResponse(err, requestId);
      status = res.status;
      return res;
    } finally {
      logger.debug({ requestId, method: req.method, path: req.nextUrl.pathname, status }, "portal-api");
    }
  };
}

/** Wrapper für Routen des Portals ohne Sitzung (Anmeldung). */
export function publicPortalApi<P extends RouteParams = RouteParams>(handler: PublicHandler<P>) {
  return async (req: NextRequest, route: { params: Promise<P> }): Promise<Response> => {
    const requestId = requestIdOf(req);
    try {
      assertHostAllowed(req);
      assertPortalOrigin(req);
      return toResponse(await handler({ req, params: await route.params, requestId, ip: clientIp(req) }), requestId);
    } catch (err) {
      return errorResponse(err, requestId);
    }
  };
}
