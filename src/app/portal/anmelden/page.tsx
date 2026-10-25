/* eslint-disable @next/next/no-img-element -- fest hinterlegte Markendatei */
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BrandX } from "@/components/portal/brand-x";
import { PortalLanguageSwitch } from "@/components/portal/context";
import { PortalDevLogin } from "@/components/portal/dev-login";
import { PortalEmailLogin } from "@/components/portal/email-login";
import { env } from "@/lib/env";
import { portalText } from "@/lib/i18n/portal";
import { portalHref } from "@/lib/portal-host";
import { currentPortalLanguage, getPortalSession } from "@/modules/portal/current";
import { emailLoginAvailable } from "@/modules/portal/email-login";
import { safePortalReturnTo } from "@/modules/portal/entra";

export async function generateMetadata(): Promise<Metadata> {
  return { title: portalText(await currentPortalLanguage(null)).meta.login };
}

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
  // Vor der Anmeldung: Wahl im Portal (Cookie), sonst die Sprache des Browsers.
  const lang = await currentPortalLanguage(null);
  const t = portalText(lang).login;
  // Feste Texte je Fehlercode – aus der URL wird nie freier Text angezeigt.
  const errorCode = typeof params.error === "string" ? params.error : null;
  const error = errorCode ? (t.errors[errorCode] ?? t.errors.provider_error) : null;
  const emailLogin = emailLoginAvailable();

  return (
    <main className="grid min-h-dvh lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]" lang={lang === "EN" ? "en" : "de"}>
      <section className="relative overflow-hidden bg-band px-6 pt-8 pb-12 text-band-ink sm:px-10 lg:flex lg:flex-col lg:justify-between lg:px-14 lg:py-12">
        <BrandX className="pointer-events-none absolute -right-28 -bottom-40 size-[34rem] opacity-40 lg:-right-24 lg:-bottom-24 lg:size-[44rem] dark:opacity-[0.28]" />
        <div className="relative flex items-center justify-between gap-3">
          <img src="/brand/xperteer-logo-white.webp" alt="xperteer – we run your business" width={168} height={34} className="block" />
          <PortalLanguageSwitch lang={lang} />
        </div>
        <div className="relative mt-14 max-w-md lg:mt-0">
          <h1 className="text-[30px] leading-[1.15] font-semibold tracking-[-0.015em] text-balance sm:text-[40px]">{t.headline}</h1>
          <p className="mt-4 max-w-sm text-[16px] text-band-ink-2">{t.subline}</p>
        </div>
        <p className="relative mt-10 hidden text-[13px] text-band-ink-2 lg:block">{t.footer}</p>
      </section>

      <section className="flex items-start justify-center px-6 py-10 sm:px-10 lg:items-center">
        <div className="w-full max-w-sm">
          <h2 className="text-[22px] font-semibold tracking-tight">{t.title}</h2>
          <p className="mt-1.5 text-ink-2">{t.hint}</p>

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
              {t.microsoft}
            </a>
          ) : emailLogin ? null : (
            <p className="mt-6 rounded-lg border border-line bg-surface px-3.5 py-3 text-[14px] text-ink-2">{t.notConfigured}</p>
          )}

          {emailLogin ? (
            <>
              {e.portal.entraConfigured ? (
                <div className="mt-6 flex items-center gap-3 text-[13px] text-ink-3" aria-hidden>
                  <span className="h-px flex-1 bg-line" />
                  {t.or}
                  <span className="h-px flex-1 bg-line" />
                </div>
              ) : null}
              <PortalEmailLogin returnTo={returnTo} lang={lang} primary={!e.portal.entraConfigured} />
            </>
          ) : null}

          <p className="mt-6 text-[14px] text-ink-3">{t.noAccess}</p>

          {e.devLoginEnabled ? <PortalDevLogin returnTo={returnTo} home={portalHref("/", prefix)} lang={lang} /> : null}
        </div>
      </section>
    </main>
  );
}
