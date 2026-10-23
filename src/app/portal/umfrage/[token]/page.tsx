/* eslint-disable @next/next/no-img-element -- fest hinterlegte Markendatei */
import type { Metadata } from "next";
import { BrandX } from "@/components/portal/brand-x";
import { SurveyForm, type SurveyViewDto } from "@/components/portal/survey";
import { ratingFromParam } from "@/modules/survey/policy";
import { getSurveyByToken } from "@/modules/survey/service";

/** Der Link enthält den Zugang zur Umfrage: nicht indexieren und nicht als Referrer weitergeben. */
export const metadata: Metadata = { title: "Ihre Bewertung", robots: { index: false, follow: false }, referrer: "no-referrer" };

/**
 * Öffentliche Zufriedenheitsumfrage (ohne Anmeldung): Zugang über das signierte Token aus der E-Mail. Der Aufruf
 * ändert nichts – die gewählte Bewertung aus dem Link ist nur vorbelegt, gespeichert wird mit „Bewertung senden“.
 */
export default async function SurveyPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ bewertung?: string | string[] }> }) {
  const { token } = await params;
  const view = await getSurveyByToken(token);
  const preselect = ratingFromParam((await searchParams).bewertung);
  return (
    <main className="min-h-dvh">
      <section className="relative overflow-hidden bg-band px-5 pt-6 pb-16 text-band-ink sm:px-8">
        <BrandX className="pointer-events-none absolute -top-24 -right-24 size-[22rem] opacity-30 dark:opacity-20" />
        <div className="relative mx-auto max-w-xl">
          <img src="/brand/xperteer-logo-white.webp" alt="xperteer – we run your business" width={136} height={28} className="block" />
          <h1 className="mt-8 text-[26px] leading-tight font-semibold tracking-[-0.01em] sm:text-[30px]">Wie war unser Support?</h1>
          {view.state !== "invalid" ? (
            <p className="mt-2 text-band-ink-2">
              Ihr Anliegen <span className="font-medium text-band-ink">{view.ticket.reference}</span> · {view.ticket.subject}
            </p>
          ) : null}
        </div>
      </section>
      <section className="relative mx-auto -mt-10 max-w-xl px-3 pb-10 sm:px-5">
        <div className="rounded-2xl border border-line bg-surface px-4 py-5 shadow-[var(--shadow-pop)] sm:px-6 sm:py-6">
          {view.state === "invalid" ? (
            <div>
              <h2 className="text-[17px] font-medium">Dieser Link ist nicht gültig.</h2>
              <p className="mt-2 text-ink-2">Bitte verwenden Sie den Link aus der E-Mail unverändert. Bei Fragen erreichen Sie den xperteer Support wie gewohnt per E-Mail oder Telefon.</p>
            </div>
          ) : (
            <SurveyForm initial={JSON.parse(JSON.stringify(view)) as SurveyViewDto} preselect={view.state === "open" ? preselect : null} action={`/api/portal/umfrage/${encodeURIComponent(token)}`} />
          )}
        </div>
        <p className="mt-4 px-1 text-[12px] text-ink-3">
          Gespeichert werden nur Ihre Bewertung und Ihr freiwilliger Kommentar – sie helfen uns, besser zu werden, und sind nur für das Support-Team sichtbar. xperteer GmbH
        </p>
      </section>
    </main>
  );
}
