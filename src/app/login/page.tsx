import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BrandLogo } from "@/components/common/brand";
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
  if (await getCurrentCtx()) redirect(returnTo === "/" ? "/tickets" : returnTo);
  const e = env();
  const errorCode = typeof params.error === "string" ? params.error : null;
  const error = errorCode ? (ERRORS[errorCode] ?? ERRORS.provider_error) : null;

  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-7">
          <BrandLogo width={220} className="mb-7 block" />
          <h1 className="text-[22px] leading-tight font-semibold tracking-tight">ServiceDesk</h1>
          <p className="mt-1.5 text-ink-2">Anmeldung für Mitarbeiter der xperteer GmbH.</p>
        </div>

        {error ? (
          <div role="alert" className="mb-4 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-[12px] text-danger">
            {error}
          </div>
        ) : null}

        {e.entraConfigured ? (
          <a
            href={`/api/auth/login?returnTo=${encodeURIComponent(returnTo)}`}
            className="flex h-10 w-full items-center justify-center gap-2.5 rounded-md bg-accent font-medium text-accent-ink transition-colors hover:bg-accent-hover"
          >
            <svg viewBox="0 0 21 21" className="size-4" aria-hidden>
              <rect x="1" y="1" width="9" height="9" fill="#f25022" />
              <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
              <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
              <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
            </svg>
            Mit Microsoft anmelden
          </a>
        ) : (
          <div className="rounded-md border border-line bg-surface px-3 py-2.5 text-[12px] text-ink-2">
            Microsoft Entra ID ist in dieser Umgebung nicht konfiguriert. Die Einrichtung ist in der Datei README.md beschrieben.
          </div>
        )}

        {e.devLoginEnabled ? <DevLogin returnTo={returnTo === "/" ? "/tickets" : returnTo} /> : null}
      </div>
    </main>
  );
}
