/* eslint-disable @next/next/no-img-element -- fest hinterlegte Markendatei */
import type { Metadata } from "next";
import { BrandX } from "@/components/portal/brand-x";
import { PortalLanguageSwitch } from "@/components/portal/context";
import { SurveyForm, type SurveyViewDto } from "@/components/portal/survey";
import { portalText } from "@/lib/i18n/portal";
import { currentPortalLanguage } from "@/modules/portal/current";
import { ratingFromParam } from "@/modules/survey/policy";
import { getSurveyByToken } from "@/modules/survey/service";

/** Der Link enthält den Zugang zur Umfrage: nicht indexieren und nicht als Referrer weitergeben. */
export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const view = await getSurveyByToken((await params).token);
  const lang = await currentPortalLanguage(view.state === "invalid" ? null : view.language);
  return { title: portalText(lang).meta.survey, robots: { index: false, follow: false }, referrer: "no-referrer" };
}

/**
 * Öffentliche Zufriedenheitsumfrage (ohne Anmeldung): Zugang über das signierte Token aus der E-Mail. Der Aufruf
 * ändert nichts – die gewählte Bewertung aus dem Link ist nur vorbelegt, gespeichert wird mit „Bewertung senden“.
 * Sprache: Wahl im Portal (Cookie), sonst die des Ansprechpartners, an den die Umfrage ging.
 */
export default async function SurveyPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ bewertung?: string | string[] }> }) {
  const { token } = await params;
  const view = await getSurveyByToken(token);
  const preselect = ratingFromParam((await searchParams).bewertung);
  const lang = await currentPortalLanguage(view.state === "invalid" ? null : view.language);
  const t = portalText(lang).survey;
  return (
    <main className="min-h-dvh" lang={lang === "EN" ? "en" : "de"}>
      <section className="relative overflow-hidden bg-band px-5 pt-6 pb-16 text-band-ink sm:px-8">
        <BrandX className="pointer-events-none absolute -top-24 -right-24 size-[22rem] opacity-30 dark:opacity-20" />
        <div className="relative mx-auto max-w-xl">
          <div className="flex items-center justify-between gap-3">
            <img src="/brand/xperteer-logo-white.webp" alt="xperteer – we run your business" width={136} height={28} className="block" />
            <PortalLanguageSwitch lang={lang} />
          </div>
          <h1 className="mt-8 text-[26px] leading-tight font-semibold tracking-[-0.01em] sm:text-[30px]">{t.pageTitle}</h1>
          {view.state !== "invalid" ? (
            <p className="mt-2 text-band-ink-2">
              {t.yourRequest} <span className="font-medium text-band-ink">{view.ticket.reference}</span> · {view.ticket.subject}
            </p>
          ) : null}
        </div>
      </section>
      <section className="relative mx-auto -mt-10 max-w-xl px-3 pb-10 sm:px-5">
        <div className="rounded-2xl border border-line bg-surface px-4 py-5 shadow-[var(--shadow-pop)] sm:px-6 sm:py-6">
          {view.state === "invalid" ? (
            <div>
              <h2 className="text-[17px] font-medium">{t.invalidTitle}</h2>
              <p className="mt-2 text-ink-2">{t.invalidText}</p>
            </div>
          ) : (
            <SurveyForm initial={JSON.parse(JSON.stringify(view)) as SurveyViewDto} preselect={view.state === "open" ? preselect : null} action={`/api/portal/umfrage/${encodeURIComponent(token)}`} lang={lang} />
          )}
        </div>
        <p className="mt-4 px-1 text-[12px] text-ink-3">{t.privacy}</p>
      </section>
    </main>
  );
}
