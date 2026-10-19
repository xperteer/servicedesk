import * as oidc from "openid-client";
import { env } from "@/lib/env";
import { ForbiddenError } from "@/lib/errors";
import { portalHref } from "@/lib/portal-host";

/**
 * Anmeldung im Kundenportal über Microsoft Entra ID – nur Geschäftskonten (Arbeits- oder Schulkonten) beliebiger
 * Mandanten: Authority „organizations“, Authorization Code Flow mit PKCE, State und Nonce wie bei der Anmeldung der
 * Mitarbeiter, aber mit eigener App-Registrierung („xperteer Support-Portal“, signInAudience AzureADMultipleOrgs).
 *
 * Aussteller: Bei mehreren Mandanten ist der Aussteller im Discovery-Dokument eine Vorlage
 * (`https://login.microsoftonline.com/{tenantid}/v2.0`). `openid-client` setzt dafür den Mandanten aus dem
 * signierten Token (`tid`) ein und vergleicht dann `iss` exakt; `validatePortalClaims` prüft dasselbe noch einmal
 * und lehnt private Microsoft-Konten (Mandant der Verbraucherkonten) ab.
 */

export const PORTAL_OIDC_FLOW_COOKIE = "sd_portal_oidc";
export const PORTAL_OIDC_COOKIE_PATH = "/api/portal/auth";
export const MICROSOFT_LOGIN = "https://login.microsoftonline.com";
/** Mandant der privaten Microsoft-Konten (outlook.com, hotmail.com …) – im Portal nicht zugelassen. */
export const CONSUMER_TENANT_ID = "9188040d-6c67-4c5b-b112-36a304b66dad";
/** Erbeten werden nur die Angaben zur Person – keine Berechtigung für Microsoft Graph (siehe docs/PORTAL.md, Einwilligung). */
export const PORTAL_SCOPES = "openid profile email";

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type PortalLoginFlow = { state: string; nonce: string; codeVerifier: string; returnTo: string };
export type PortalProfile = { tenantId: string; objectId: string; email: string; name: string };

export type PortalDeniedReason =
  | "personal_account"
  | "invalid_token"
  | "no_identity"
  | "no_contact"
  | "not_enabled"
  | "inactive"
  | "ambiguous"
  | "linked_elsewhere";

/** Abgelehnte Anmeldung im Portal. Der Grund steht im Audit-Log; der Kunde sieht nur einen festen Text. */
export class PortalLoginDenied extends ForbiddenError {
  constructor(
    public readonly reason: PortalDeniedReason,
    message: string,
    public readonly subject: { email?: string; contactId?: string; tenantId?: string } = {},
  ) {
    super(message);
  }
}

/**
 * Prüft die Angaben des ID-Tokens (Signatur, Zielgruppe, Ablauf und Nonce prüft bereits `openid-client`):
 *  - `tid`: Mandant als GUID, nicht der Mandant privater Microsoft-Konten;
 *  - `iss`: genau der Aussteller dieses Mandanten;
 *  - `oid`: unveränderliche Objekt-ID des Kontos im Mandanten;
 *  - E-Mail: der Anmeldename (`preferred_username`, UPN) – dessen Domain muss der Mandant bestätigt haben; ersatzweise
 *    der `email`-Claim (für Apps mehrerer Mandanten liefert Entra ID ihn nur mit bestätigter Domain). Gastkonten
 *    (#EXT#) sind keine E-Mail-Adressen und werden nicht verwendet.
 */
export function validatePortalClaims(claims: Record<string, unknown>, loginBase = MICROSOFT_LOGIN): PortalProfile {
  const tid = typeof claims.tid === "string" ? claims.tid.toLowerCase() : "";
  if (!GUID.test(tid)) throw new PortalLoginDenied("invalid_token", "Die Anmeldung lieferte keinen gültigen Mandanten.");
  if (tid === CONSUMER_TENANT_ID) {
    throw new PortalLoginDenied("personal_account", "Bitte melden Sie sich mit Ihrem Geschäftskonto an – private Microsoft-Konten werden nicht unterstützt.", { tenantId: tid });
  }
  if (claims.iss !== `${loginBase}/${tid}/v2.0`) throw new PortalLoginDenied("invalid_token", "Die Anmeldung stammt nicht vom erwarteten Aussteller.", { tenantId: tid });
  const oid = typeof claims.oid === "string" ? claims.oid.toLowerCase() : "";
  if (!GUID.test(oid)) throw new PortalLoginDenied("no_identity", "Das Konto liefert keine Objekt-ID.", { tenantId: tid });
  const candidates = [claims.preferred_username, claims.email]
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.trim().toLowerCase())
    .filter((v) => EMAIL.test(v) && !v.includes("#ext#"));
  const email = candidates[0];
  if (!email) throw new PortalLoginDenied("no_identity", "Das Konto liefert keine E-Mail-Adresse.", { tenantId: tid });
  const name = typeof claims.name === "string" && claims.name.trim() ? claims.name.trim().slice(0, 200) : email;
  return { tenantId: tid, objectId: oid, email, name };
}

/**
 * Rücksprungziel nach der Anmeldung: nur Seiten des Portals (ohne API), geprüft über die URL-Auflösung gegen den eigenen
 * Ursprung – keine offenen Weiterleitungen.
 */
export function safePortalReturnTo(value: unknown, pathPrefix: "" | "/portal"): string {
  const home = portalHref("/", pathPrefix);
  if (typeof value !== "string" || !value.startsWith("/")) return home;
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return home;
  const base = "http://intern.invalid";
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    return home;
  }
  if (url.origin !== base || url.pathname.startsWith("//") || url.pathname.startsWith("/api/")) return home;
  if (pathPrefix && url.pathname !== pathPrefix && !url.pathname.startsWith(`${pathPrefix}/`)) return home;
  if (url.pathname.endsWith("/anmelden")) return home;
  return `${url.pathname}${url.search}`;
}

let configPromise: Promise<oidc.Configuration> | undefined;

async function configuration(): Promise<oidc.Configuration> {
  const portal = env().portal;
  if (!portal.entraConfigured) throw new ForbiddenError("Die Anmeldung im Kundenportal ist nicht eingerichtet.");
  configPromise ??= oidc.discovery(new URL(`${MICROSOFT_LOGIN}/organizations/v2.0`), portal.clientId!, portal.clientSecret!).catch((err) => {
    configPromise = undefined;
    throw err;
  });
  return configPromise;
}

export async function beginPortalLogin(returnTo: string): Promise<{ url: string; flow: PortalLoginFlow }> {
  const config = await configuration();
  const codeVerifier = oidc.randomPKCECodeVerifier();
  const flow: PortalLoginFlow = { state: oidc.randomState(), nonce: oidc.randomNonce(), codeVerifier, returnTo: safePortalReturnTo(returnTo, env().portal.pathPrefix) };
  const url = oidc.buildAuthorizationUrl(config, {
    redirect_uri: env().portal.redirectUri,
    scope: PORTAL_SCOPES,
    state: flow.state,
    nonce: flow.nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(codeVerifier),
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return { url: url.toString(), flow };
}

export async function completePortalLogin(search: string, flow: PortalLoginFlow): Promise<PortalProfile> {
  const config = await configuration();
  const currentUrl = new URL(env().portal.redirectUri);
  currentUrl.search = search;
  const tokens = await oidc.authorizationCodeGrant(config, currentUrl, { pkceCodeVerifier: flow.codeVerifier, expectedState: flow.state, expectedNonce: flow.nonce });
  const claims = tokens.claims();
  if (!claims) throw new PortalLoginDenied("invalid_token", "Die Anmeldung lieferte kein ID-Token.");
  return validatePortalClaims(claims as Record<string, unknown>);
}
