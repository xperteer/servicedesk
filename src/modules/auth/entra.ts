import * as oidc from "openid-client";
import { audit } from "@/modules/audit/audit";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { ForbiddenError } from "@/lib/errors";
import { logger } from "@/lib/logger";

/**
 * Anmeldung über Microsoft Entra ID (OpenID Connect, Authorization Code Flow mit PKCE).
 * Es wird ausschließlich der konfigurierte Mandant akzeptiert (Single-Tenant).
 */

export type LoginFlow = { state: string; nonce: string; codeVerifier: string; returnTo: string };
export type EntraProfile = { oid: string; tenantId: string; email: string; name: string };

export const OIDC_FLOW_COOKIE = "sd_oidc";

let configPromise: Promise<oidc.Configuration> | undefined;

function redirectUri(): string {
  return new URL("/api/auth/callback", env().APP_URL).toString();
}

async function configuration(): Promise<oidc.Configuration> {
  const e = env();
  if (!e.entraConfigured) throw new ForbiddenError("Microsoft Entra ID ist nicht konfiguriert.");
  configPromise ??= oidc
    .discovery(new URL(`https://login.microsoftonline.com/${e.ENTRA_TENANT_ID}/v2.0`), e.ENTRA_CLIENT_ID!, e.ENTRA_CLIENT_SECRET!)
    .catch((err) => {
      configPromise = undefined;
      throw err;
    });
  return configPromise;
}

/**
 * Rücksprungziel nach der Anmeldung: ausschließlich interne Pfade. Geprüft wird das Ergebnis der
 * URL-Auflösung (Browser entfernen z. B. Tabs und Zeilenumbrüche, wodurch „/\t/host“ zu „//host“ würde).
 */
export function safeReturnTo(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/")) return "/";
  // Steuerzeichen und Backslashes kommen in legitimen Pfaden nicht vor.
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return "/";
  const base = "http://intern.invalid";
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    return "/";
  }
  if (url.origin !== base || url.pathname.startsWith("//") || url.pathname.startsWith("/api/")) return "/";
  return `${url.pathname}${url.search}`;
}

export type LoginDeniedReason = "not_provisioned" | "inactive" | "foreign_tenant" | "linked_elsewhere" | "no_identity";

/** Abgelehnte Anmeldung mit festem Grund – die Login-Seite zeigt dazu einen fest hinterlegten Text. */
export class LoginDeniedError extends ForbiddenError {
  constructor(
    public readonly reason: LoginDeniedReason,
    message: string,
    /** Für das Audit-Log: wer es versucht hat, soweit bekannt. */
    public readonly subject: { email?: string; userId?: string } = {},
  ) {
    super(message);
  }
}

/**
 * Protokolliert eine abgelehnte Anmeldung. So weit kommt nur, wer sich bei Microsoft erfolgreich
 * angemeldet hat – der Eintrag zeigt also, welches Konto vergeblich Zugang gesucht hat.
 * Ein Fehler beim Protokollieren ändert nichts an der Ablehnung.
 */
export async function auditLoginDenied(err: LoginDeniedError, request: { ip?: string; requestId?: string }): Promise<void> {
  try {
    await audit(
      prisma,
      { actorType: "SYSTEM", user: null, scope: { kind: "all" }, ip: request.ip, requestId: request.requestId },
      { action: "auth.login_denied", entityType: "user", entityId: err.subject.userId ?? "unbekannt", metadata: { method: "ENTRA", reason: err.reason, email: err.subject.email ?? null } },
    );
  } catch (auditError) {
    logger.error({ err: auditError }, "Abgelehnte Anmeldung konnte nicht protokolliert werden");
  }
}

export async function beginLogin(returnTo: string): Promise<{ url: string; flow: LoginFlow }> {
  const config = await configuration();
  const codeVerifier = oidc.randomPKCECodeVerifier();
  const flow: LoginFlow = { state: oidc.randomState(), nonce: oidc.randomNonce(), codeVerifier, returnTo: safeReturnTo(returnTo) };
  const url = oidc.buildAuthorizationUrl(config, {
    redirect_uri: redirectUri(),
    scope: "openid profile email",
    state: flow.state,
    nonce: flow.nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(codeVerifier),
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return { url: url.toString(), flow };
}

export async function completeLogin(search: string, flow: LoginFlow): Promise<EntraProfile> {
  const config = await configuration();
  const currentUrl = new URL(redirectUri());
  currentUrl.search = search;
  const tokens = await oidc.authorizationCodeGrant(config, currentUrl, {
    pkceCodeVerifier: flow.codeVerifier,
    expectedState: flow.state,
    expectedNonce: flow.nonce,
  });
  const claims = tokens.claims();
  if (!claims) throw new LoginDeniedError("no_identity", "Die Anmeldung lieferte kein ID-Token.");
  const tenantId = String(claims.tid ?? "");
  if (tenantId !== env().ENTRA_TENANT_ID) throw new LoginDeniedError("foreign_tenant", "Anmeldung aus einem fremden Mandanten ist nicht erlaubt.");
  const oid = String(claims.oid ?? claims.sub);
  // Maßgeblich ist der vom Mandanten vergebene Anmeldename (UPN); der frei pflegbare
  // `email`-Claim dient nur als Rückfall, wenn kein UPN geliefert wird.
  const email = String(claims.preferred_username ?? claims.email ?? "").toLowerCase();
  if (!email) throw new LoginDeniedError("no_identity", "Das Konto liefert keinen Anmeldenamen.");
  return { oid, tenantId, email, name: String(claims.name ?? email) };
}

/**
 * Ordnet ein Entra-Profil einem Benutzer zu. Es gibt keine offene Registrierung:
 * zugelassen sind vorab angelegte Benutzer, in INITIAL_ADMIN_EMAILS genannte Adressen
 * und – nur bei ENTRA_AUTO_PROVISION=true – weitere Konten des eigenen Mandanten.
 */
export async function resolveEntraUser(profile: EntraProfile) {
  const e = env();
  let user = await prisma.user.findUnique({ where: { entraObjectId: profile.oid } });
  if (!user) {
    const byEmail = await prisma.user.findUnique({ where: { email: profile.email } });
    if (byEmail) {
      if (byEmail.entraObjectId && byEmail.entraObjectId !== profile.oid) {
        throw new LoginDeniedError("linked_elsewhere", "Dieses Benutzerkonto ist mit einem anderen Entra-Konto verknüpft.", { email: profile.email, userId: byEmail.id });
      }
      user = await prisma.user.update({ where: { id: byEmail.id }, data: { entraObjectId: profile.oid, name: byEmail.name || profile.name } });
    }
  }
  if (!user) {
    const isInitialAdmin = e.INITIAL_ADMIN_EMAILS.includes(profile.email);
    if (!isInitialAdmin && !e.ENTRA_AUTO_PROVISION) {
      logger.warn({ email: profile.email }, "Anmeldung abgelehnt: Benutzer nicht angelegt");
      throw new LoginDeniedError("not_provisioned", "Für dieses Konto ist kein Zugang eingerichtet. Bitte wenden Sie sich an einen Administrator.", { email: profile.email });
    }
    user = await prisma.user.create({
      data: { email: profile.email, name: profile.name, entraObjectId: profile.oid, role: isInitialAdmin ? "ADMIN" : "AGENT" },
    });
  }
  if (!user.isActive) throw new LoginDeniedError("inactive", "Dieses Benutzerkonto ist deaktiviert.", { email: user.email, userId: user.id });
  return user;
}
