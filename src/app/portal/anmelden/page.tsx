/* eslint-disable @next/next/no-img-element -- fest hinterlegte Markendatei */
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BrandX } from "@/components/portal/brand-x";
import { PortalDevLogin } from "@/components/portal/dev-login";
import { env } from "@/lib/env";
import { portalHref } from "@/lib/portal-host";
import { getPortalSession } from "@/modules/portal/current";
import { safePortalReturnTo } from "@/modules/portal/entra";

export const metadata: Metadata = { title: "Anmelden" };

// Feste Texte je Fehlercode – aus der URL wird nie freier Text angezeigt.
const ERRORS: Record<string, string> = {
  no_access: "Kein Zugang – bitte wenden Sie sich an xperteer. Wir schalten Ihr Konto gern für das Kundenportal frei.",
  personal_account: "Bitte melden Sie sich mit Ihrem Geschäftskonto (Microsoft 365) an. Private Microsoft-Konten werden nicht unterstützt.",
  consent_required:
    "Ihr Unternehmen muss der Anmeldung beim xperteer Kundenportal einmalig zustimmen. Bitte wenden Sie sich an Ihre IT – oder an xperteer, wir helfen dabei.",
  flow_expired: "Die Anmeldung ist abgelaufen. Bitte versuchen Sie es erneut.",
  provider_error: "Die Anmeldung bei Microsoft hat nicht geklappt. Bitte versuchen Sie es erneut.",
  rate_limited: "Zu viele Anmeldeversuche. Bitte warten Sie einige Minuten.",
  not_configured: "Die Anmeldung ist noch nicht eingerichtet. Bitte wenden Sie sich an xperteer.",
};

function MicrosoftLogo() {
  return (
    <svg viewBox="0 0 21 21" className="size-[18px]" aria-hidden>
      <rect x="1" y="1" width="9" height="9" fill="#f25022" />
      <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
      <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
      <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
    </svg>
  );
}

export default async function PortalLoginPage({ searchParams }: { searchParams: Promise<{ returnTo?: string | string[]; error?: string | string[] }> }) {
  const e = env();
  const prefix = e.portal.pathPrefix;
  const params = await searchParams;
  const returnTo = safePortalReturnTo(params.returnTo, prefix);
  if (await getPortalSession()) redirect(returnTo);
  const errorCode = typeof params.error === "string" ? params.error : null;
  const error = errorCode ? (ERRORS[errorCode] ?? ERRORS.provider_error) : null;

  return (
    <main className="grid min-h-dvh lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
      <section className="relative overflow-hidden bg-band px-6 pt-8 pb-12 text-band-ink sm:px-10 lg:flex lg:flex-col lg:justify-between lg:px-14 lg:py-12">
        <BrandX className="pointer-events-none absolute -right-28 -bottom-40 size-[34rem] opacity-40 lg:-right-24 lg:-bottom-24 lg:size-[44rem] dark:opacity-[0.28]" />
        <img src="/brand/xperteer-logo-white.webp" alt="xperteer – we run your business" width={168} height={34} className="relative block" />
        <div className="relative mt-14 max-w-md lg:mt-0">
          <h1 className="text-[30px] leading-[1.15] font-semibold tracking-[-0.015em] text-balance sm:text-[40px]">Ihr direkter Draht zum xperteer Support</h1>
          <p className="mt-4 max-w-sm text-[16px] text-band-ink-2">Tickets eröffnen, Antworten lesen, Lösungen nachschlagen – mit Ihrem Microsoft-Geschäftskonto.</p>
        </div>
        <p className="relative mt-10 hidden text-[13px] text-band-ink-2 lg:block">xperteer GmbH · Kundenportal</p>
      </section>

      <section className="flex items-start justify-center px-6 py-10 sm:px-10 lg:items-center">
        <div className="w-full max-w-sm">
          <h2 className="text-[22px] font-semibold tracking-tight">Anmelden</h2>
          <p className="mt-1.5 text-ink-2">Mit dem Konto, das Sie für Microsoft 365 in Ihrem Unternehmen verwenden.</p>

          {error ? (
            <div role="alert" className="mt-5 rounded-lg border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-[14px] text-danger">
              {error}
            </div>
          ) : null}

          {e.portal.entraConfigured ? (
            <a
              href={`/api/portal/auth/login?returnTo=${encodeURIComponent(returnTo)}`}
              className="mt-6 flex h-12 w-full items-center justify-center gap-3 rounded-full bg-band font-semibold text-band-ink transition-colors hover:bg-brand-navy dark:bg-accent dark:text-accent-ink dark:hover:bg-accent-hover"
            >
              <MicrosoftLogo />
              Mit Microsoft anmelden
            </a>
          ) : (
            <p className="mt-6 rounded-lg border border-line bg-surface px-3.5 py-3 text-[14px] text-ink-2">Die Anmeldung über Microsoft ist in dieser Umgebung nicht eingerichtet (docs/PORTAL.md).</p>
          )}

          <p className="mt-6 text-[14px] text-ink-3">Noch kein Zugang? Ihr Ansprechpartner bei xperteer schaltet Sie frei.</p>

          {e.devLoginEnabled ? <PortalDevLogin returnTo={returnTo} home={portalHref("/", prefix)} /> : null}
        </div>
      </section>
    </main>
  );
}
