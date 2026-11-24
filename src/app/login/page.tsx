import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { env } from "@/lib/env";
import { getCurrentCtx } from "@/modules/auth/current";
import { safeReturnTo } from "@/modules/auth/entra";
import { DevLogin } from "./dev-login";

// Manifest auch hier: Vom Startbildschirm aus beginnt die App ohne Sitzung auf dieser Seite.
export const metadata: Metadata = { title: "Anmelden", manifest: "/manifest.webmanifest", appleWebApp: { capable: true, title: "ServiceDesk", statusBarStyle: "default" } };
export const dynamic = "force-dynamic";

// Fest hinterlegte Texte je Fehlercode – aus der URL wird nie freier Text angezeigt.
const ERRORS: Record<string, string> = {
  entra_not_configured: "Die Anmeldung über Microsoft Entra ID ist noch nicht eingerichtet (ENTRA_TENANT_ID, ENTRA_CLIENT_ID, ENTRA_CLIENT_SECRET).",
  flow_expired: "Die Anmeldung ist abgelaufen. Bitte erneut versuchen.",
  provider_error: "Die Anmeldung bei Microsoft ist fehlgeschlagen. Bitte erneut versuchen.",
  denied: "Die Anmeldung wurde abgelehnt.",
  denied_not_provisioned: "Für dieses Konto ist kein Zugang eingerichtet. Bitte wenden Sie sich an einen Administrator.",
  denied_inactive: "Dieses Benutzerkonto ist deaktiviert.",
  denied_foreign_tenant: "Anmeldung aus einem fremden Mandanten ist nicht erlaubt.",
  denied_linked_elsewhere: "Dieses Benutzerkonto ist mit einem anderen Entra-Konto verknüpft.",
  denied_no_identity: "Das Konto liefert keinen Anmeldenamen.",
};

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ returnTo?: string | string[]; error?: string | string[] }> }) {
  const params = await searchParams;
  const returnTo = safeReturnTo(params.returnTo);
  if (await getCurrentCtx()) redirect(returnTo);
  const e = env();
  const errorCode = typeof params.error === "string" ? params.error : null;
  const error = errorCode ? (ERRORS[errorCode] ?? ERRORS.provider_error) : null;

  return (
    <main className="login">
      {/* Marke: immer auf dem Dunkelblau des Logos – unabhängig vom hellen oder dunklen Design. */}
      <section className="login-brand" aria-label="xperteer ServiceDesk">
        {/* eslint-disable-next-line @next/next/no-img-element -- kleine, fest hinterlegte Markendatei */}
        <img src="/brand/xperteer-logo-white.webp" alt="xperteer – we run your business" width={210} height={42} className="relative block" />
        <div className="login-bars" aria-hidden>
          <span />
          <span />
          <span />
        </div>
        <div className="login-claim">
          <h1>ServiceDesk</h1>
          <p>Tickets, Zeiten und Kunden an einem Ort – damit bei unseren Kunden alles läuft.</p>
        </div>
        <p className="login-foot">xperteer GmbH · Wegberg</p>
      </section>

      <section className="login-form">
        <div className="login-card">
          <h2>Anmelden</h2>
          <p className="mt-2 mb-7 text-[14px] text-ink-2">Anmeldung für Mitarbeiter der xperteer GmbH.</p>

          {error ? (
            <div role="alert" className="mb-4 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-[12px] text-danger">
              {error}
            </div>
          ) : null}

          {e.entraConfigured ? (
            <>
              <a href={`/api/auth/login?returnTo=${encodeURIComponent(returnTo)}`} className="login-ms">
                <span className="login-ms-mark">
                  <svg viewBox="0 0 21 21" className="size-4" aria-hidden>
                    <rect x="1" y="1" width="9" height="9" fill="#f25022" />
                    <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
                    <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
                    <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
                  </svg>
                </span>
                Mit Microsoft anmelden
              </a>
              <p className="mt-3 text-[12px] leading-relaxed text-ink-3">Sie melden sich mit Ihrem Microsoft-365-Konto an – ein eigenes Passwort für den ServiceDesk gibt es nicht.</p>
            </>
          ) : (
            <div className="rounded-md border border-line bg-surface-2 px-3 py-2.5 text-[12px] text-ink-2">
              Microsoft Entra ID ist in dieser Umgebung nicht konfiguriert. Die Einrichtung ist in der Datei README.md beschrieben.
            </div>
          )}

          {e.portal.hostname ? (
            <p className="mt-8 border-t border-line pt-4 text-[13px] text-ink-2">
              Sie sind Kunde?{" "}
              <a href={e.portal.origin} className="font-medium text-accent hover:underline">
                Zum Kundenportal
              </a>
            </p>
          ) : null}

          {e.devLoginEnabled ? <DevLogin returnTo={returnTo} /> : null}
        </div>
      </section>
    </main>
  );
}
