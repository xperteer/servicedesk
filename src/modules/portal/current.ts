import { cookies, headers } from "next/headers";
import { notFound } from "next/navigation";
import { env } from "@/lib/env";
import { PORTAL_LANG_COOKIE, resolvePortalLang } from "@/lib/i18n/portal";
import type { Lang } from "@/lib/language";
import { PORTAL_SESSION_COOKIE, PORTAL_SESSION_COOKIE_SECURE, routePage } from "@/lib/portal-host";
import { resolvePortalSession, type ResolvedPortalSession } from "./session";

/** Für Seiten des Portals: aktuelle Portal-Sitzung oder null. */
export async function getPortalSession(): Promise<ResolvedPortalSession | null> {
  const store = await cookies();
  return resolvePortalSession(store.get(PORTAL_SESSION_COOKIE_SECURE)?.value ?? store.get(PORTAL_SESSION_COOKIE)?.value);
}

/**
 * Sprache einer Seite des Portals: Wahl im Portal (Cookie) → Sprache des angemeldeten Ansprechpartners (bzw. des
 * übergebenen, z. B. der Empfänger einer Umfrage) → Sprache des Browsers.
 */
export async function currentPortalLanguage(contactLanguage?: Lang | null): Promise<Lang> {
  const [store, head] = await Promise.all([cookies(), headers()]);
  const fromSession = contactLanguage === undefined ? ((await getPortalSession())?.contact.language ?? null) : contactLanguage;
  return resolvePortalLang({ cookie: store.get(PORTAL_LANG_COOKIE)?.value, contact: fromSession, acceptLanguage: head.get("accept-language") });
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
