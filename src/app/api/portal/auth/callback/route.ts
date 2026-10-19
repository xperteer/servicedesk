import { NextResponse } from "next/server";
import { contactCtx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { portalHref } from "@/lib/portal-host";
import { audit } from "@/modules/audit/audit";
import { publicPortalApi } from "@/modules/portal/api";
import { completePortalLogin, PORTAL_OIDC_COOKIE_PATH, PORTAL_OIDC_FLOW_COOKIE, PortalLoginDenied, safePortalReturnTo, type PortalLoginFlow } from "@/modules/portal/entra";
import { auditPortalLoginDenied, resolvePortalContact } from "@/modules/portal/login";
import { assertLoginRate } from "@/modules/portal/rate-limits";
import { createPortalSession, portalCookieName, portalCookieOptions } from "@/modules/portal/session";

function fail(code: string) {
  const portal = env().portal;
  const res = NextResponse.redirect(new URL(`${portalHref("/anmelden", portal.pathPrefix)}?error=${code}`, portal.origin));
  res.cookies.delete({ name: PORTAL_OIDC_FLOW_COOKIE, path: PORTAL_OIDC_COOKIE_PATH });
  return res;
}

/** Rücksprung von Microsoft: Code einlösen, Konto einem Ansprechpartner zuordnen, Portal-Sitzung anlegen. */
export const GET = publicPortalApi(async ({ req, ip, requestId }) => {
  try {
    assertLoginRate(ip);
  } catch (err) {
    if (err instanceof AppError) return fail("rate_limited");
    throw err;
  }
  const raw = req.cookies.get(PORTAL_OIDC_FLOW_COOKIE)?.value;
  if (!raw) return fail("flow_expired");
  let flow: PortalLoginFlow;
  try {
    flow = JSON.parse(raw) as PortalLoginFlow;
  } catch {
    return fail("flow_expired");
  }
  if (req.nextUrl.searchParams.get("error")) {
    // z. B. abgebrochen oder die Administratorzustimmung des Kunden fehlt (AADSTS65001/90094).
    const description = req.nextUrl.searchParams.get("error_description") ?? "";
    return fail(/AADSTS(65001|90094|90095)/.test(description) ? "consent_required" : "provider_error");
  }
  try {
    const profile = await completePortalLogin(req.nextUrl.search, flow);
    const contact = await resolvePortalContact(profile);
    const { token, cookieExpiresAt } = await createPortalSession({ contactId: contact.id, authMethod: "ENTRA", ip, userAgent: req.headers.get("user-agent") });
    await audit(prisma, contactCtx(contact, { ip, requestId }), { action: "portal.login", entityType: "contact", entityId: contact.id, organizationId: contact.organizationId, metadata: { method: "ENTRA", tenantId: profile.tenantId } });
    const portal = env().portal;
    const res = NextResponse.redirect(new URL(safePortalReturnTo(flow.returnTo, portal.pathPrefix), portal.origin));
    res.cookies.set(portalCookieName(), token, portalCookieOptions(cookieExpiresAt));
    res.cookies.delete({ name: PORTAL_OIDC_FLOW_COOKIE, path: PORTAL_OIDC_COOKIE_PATH });
    return res;
  } catch (err) {
    if (err instanceof PortalLoginDenied) {
      await auditPortalLoginDenied(err, { ip, requestId });
      return fail(err.reason === "personal_account" ? "personal_account" : "no_access");
    }
    logger.error({ err, requestId }, "Portal-Anmeldung fehlgeschlagen");
    return fail("provider_error");
  }
});
