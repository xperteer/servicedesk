import { NextResponse } from "next/server";
import { publicApi } from "@/lib/api";
import { env } from "@/lib/env";
import { beginLogin, OIDC_FLOW_COOKIE } from "@/modules/auth/entra";

/** Startet die Anmeldung über Microsoft Entra ID. */
export const GET = publicApi(async ({ req }) => {
  const e = env();
  if (!e.entraConfigured) return NextResponse.redirect(new URL("/login?error=entra_not_configured", e.APP_URL));
  const { url, flow } = await beginLogin(req.nextUrl.searchParams.get("returnTo") ?? "/");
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
