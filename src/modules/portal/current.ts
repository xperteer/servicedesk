import { cookies, headers } from "next/headers";
import { notFound } from "next/navigation";
import { env } from "@/lib/env";
import { PORTAL_SESSION_COOKIE, PORTAL_SESSION_COOKIE_SECURE, routePage } from "@/lib/portal-host";
import { resolvePortalSession, type ResolvedPortalSession } from "./session";

/** Für Seiten des Portals: aktuelle Portal-Sitzung oder null. */
export async function getPortalSession(): Promise<ResolvedPortalSession | null> {
  const store = await cookies();
  return resolvePortalSession(store.get(PORTAL_SESSION_COOKIE_SECURE)?.value ?? store.get(PORTAL_SESSION_COOKIE)?.value);
}

/**
 * Zweite Sicherung neben dem Proxy: Seiten des Portals gibt es nur auf seinem Host (bzw. ohne PORTAL_HOSTNAME unter
 * /portal). Ein direkter Aufruf von /portal/… auf dem Host des Arbeitsbereichs endet mit 404.
 */
export async function assertPortalHost(): Promise<void> {
  const host = (await headers()).get("host");
  const portalHostname = env().portal.hostname;
  // Auf dem Portal-Host kommen die Seiten über die Umschreibung; sonst nur ohne eigenen Host.
  const route = routePage({ host, pathname: portalHostname ? "/" : "/portal", portalHostname });
  if (route.kind !== "portal") notFound();
}
