import { NextResponse } from "next/server";
import { publicApi } from "@/lib/api";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { beginLogin, OIDC_FLOW_COOKIE } from "@/modules/auth/entra";

/** Startet die Anmeldung über Microsoft Entra ID. */
export const GET = publicApi(async ({ req, requestId }) => {
  const e = env();
  if (!e.entraConfigured) return NextResponse.redirect(new URL("/login?error=entra_not_configured", e.APP_URL));
  let login: Awaited<ReturnType<typeof beginLogin>>;
  try {
    login = await beginLogin(req.nextUrl.searchParams.get("returnTo") ?? "/");
  } catch (err) {
    // Microsoft nicht erreichbar oder Mandant/App falsch konfiguriert: verständliche Meldung statt Fehler 500.
    logger.error({ err, requestId }, "Entra-Anmeldung konnte nicht gestartet werden");
    return NextResponse.redirect(new URL("/login?error=provider_error", e.APP_URL));
  }
  const { url, flow } = login;
  const res = NextResponse.redirect(url);
  res.cookies.set(OIDC_FLOW_COOKIE, JSON.stringify(flow), {
    httpOnly: true,
    sameSite: "lax",
    secure: e.APP_URL.startsWith("https://"),
    path: "/api/auth",
    maxAge: 600,
  });
  return res;
});
