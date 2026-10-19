import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { portalHref } from "@/lib/portal-host";
import { publicPortalApi } from "@/modules/portal/api";
import { beginPortalLogin, PORTAL_OIDC_COOKIE_PATH, PORTAL_OIDC_FLOW_COOKIE } from "@/modules/portal/entra";
import { assertLoginRate } from "@/modules/portal/rate-limits";

function toLogin(error: string) {
  const portal = env().portal;
  return NextResponse.redirect(new URL(`${portalHref("/anmelden", portal.pathPrefix)}?error=${error}`, portal.origin));
}

/** Startet die Anmeldung im Kundenportal bei Microsoft (nur Geschäftskonten). */
export const GET = publicPortalApi(async ({ req, ip, requestId }) => {
  const portal = env().portal;
  if (!portal.entraConfigured) return toLogin("not_configured");
  try {
    assertLoginRate(ip);
  } catch (err) {
    if (err instanceof AppError) return toLogin("rate_limited");
    throw err;
  }
  let login: Awaited<ReturnType<typeof beginPortalLogin>>;
  try {
    login = await beginPortalLogin(req.nextUrl.searchParams.get("returnTo") ?? "/");
  } catch (err) {
    logger.error({ err, requestId }, "Portal-Anmeldung konnte nicht gestartet werden");
    return toLogin("provider_error");
  }
  const res = NextResponse.redirect(login.url);
  res.cookies.set(PORTAL_OIDC_FLOW_COOKIE, JSON.stringify(login.flow), {
    httpOnly: true,
    sameSite: "lax",
    secure: portal.origin.startsWith("https://"),
    path: PORTAL_OIDC_COOKIE_PATH,
    maxAge: 600,
  });
  return res;
});
