import { NextResponse } from "next/server";
import { publicApi } from "@/lib/api";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { audit } from "@/modules/audit/audit";
import { auditLoginDenied, completeLogin, LoginDeniedError, OIDC_FLOW_COOKIE, resolveEntraUser, safeReturnTo, type LoginFlow } from "@/modules/auth/entra";
import { createSession, SESSION_COOKIE, sessionCookieOptions } from "@/modules/auth/session";

function fail(code: string) {
  const url = new URL("/login", env().APP_URL);
  url.searchParams.set("error", code);
  const res = NextResponse.redirect(url);
  res.cookies.delete({ name: OIDC_FLOW_COOKIE, path: "/api/auth" });
  return res;
}

/** Rücksprung von Microsoft Entra ID: Code einlösen, Benutzer zuordnen, Sitzung anlegen. */
export const GET = publicApi(async ({ req, ip, requestId }) => {
  const raw = req.cookies.get(OIDC_FLOW_COOKIE)?.value;
  if (!raw) return fail("flow_expired");
  let flow: LoginFlow;
  try {
    flow = JSON.parse(raw) as LoginFlow;
  } catch {
    return fail("flow_expired");
  }
  if (req.nextUrl.searchParams.get("error")) return fail("provider_error");

  try {
    const profile = await completeLogin(req.nextUrl.search, flow);
    const user = await resolveEntraUser(profile);
    const { token, cookieExpiresAt } = await createSession({ userId: user.id, authMethod: "ENTRA", ip, userAgent: req.headers.get("user-agent") });
    await audit(
      prisma,
      { actorType: "USER", user: { id: user.id, email: user.email, name: user.name, role: user.role }, scope: { kind: "all" }, ip, requestId },
      { action: "auth.login", entityType: "user", entityId: user.id, metadata: { method: "ENTRA" } },
    );
    // Das Ziel stammt aus einem Cookie und wird deshalb erneut geprüft.
    const res = NextResponse.redirect(new URL(safeReturnTo(flow.returnTo), env().APP_URL));
    res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions(cookieExpiresAt));
    res.cookies.delete({ name: OIDC_FLOW_COOKIE, path: "/api/auth" });
    return res;
  } catch (err) {
    if (err instanceof LoginDeniedError) {
      await auditLoginDenied(err, { ip, requestId });
      return fail(`denied_${err.reason}`);
    }
    if (err instanceof AppError) return fail("denied");
    logger.error({ err, requestId }, "Entra-Anmeldung fehlgeschlagen");
    return fail("provider_error");
  }
});
