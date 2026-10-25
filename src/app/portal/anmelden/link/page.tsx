/* eslint-disable @next/next/no-img-element -- fest hinterlegte Markendatei */
import type { Metadata } from "next";
import Link from "next/link";
import { PortalEmailLinkConfirm } from "@/components/portal/email-login";
import { env } from "@/lib/env";
import { portalText } from "@/lib/i18n/portal";
import { portalHref } from "@/lib/portal-host";
import { currentPortalLanguage } from "@/modules/portal/current";
import { safePortalReturnTo } from "@/modules/portal/entra";

export async function generateMetadata(): Promise<Metadata> {
  return { title: portalText(await currentPortalLanguage(null)).meta.login };
}

/**
 * Ziel des Anmeldelinks aus der E-Mail. Die Seite selbst meldet nicht an – erst der Klick auf „Jetzt anmelden“
 * (Sicherheitsfilter in E-Mail-Systemen rufen Links vorab auf und würden ihn sonst verbrauchen). Ohne Robots-Index.
 */
export default async function PortalEmailLinkPage({ searchParams }: { searchParams: Promise<{ token?: string | string[]; returnTo?: string | string[] }> }) {
  const params = await searchParams;
  const prefix = env().portal.pathPrefix;
  const lang = await currentPortalLanguage(null);
  const t = portalText(lang).login;
  const token = typeof params.token === "string" && /^[A-Za-z0-9_-]{20,100}$/.test(params.token) ? params.token : null;
  const returnTo = safePortalReturnTo(params.returnTo, prefix);
  return (
    <main className="flex min-h-dvh items-start justify-center bg-canvas px-6 py-16 sm:items-center" lang={lang === "EN" ? "en" : "de"}>
      <div className="w-full max-w-sm rounded-2xl border border-line bg-surface p-6 shadow-sm sm:p-8">
        <img src="/brand/xperteer-logo.webp" alt="xperteer – we run your business" width={140} height={28} className="block dark:hidden" />
        <img src="/brand/xperteer-logo-white.webp" alt="" width={140} height={28} className="hidden dark:block" />
        <h1 className="mt-6 text-[22px] font-semibold tracking-tight">{t.linkTitle}</h1>
        {token ? (
          <>
            <p className="mt-1.5 text-ink-2">{t.linkText}</p>
            <PortalEmailLinkConfirm token={token} returnTo={returnTo} lang={lang} />
          </>
        ) : (
          <p role="alert" className="mt-3 text-danger">
            {t.linkMissing}
          </p>
        )}
        <Link href={portalHref("/anmelden", prefix)} className="mt-5 inline-block text-[14px] text-accent hover:underline">
          {t.backToLogin}
        </Link>
      </div>
    </main>
  );
}
