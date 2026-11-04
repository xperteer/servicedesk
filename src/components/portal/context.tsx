"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { PORTAL_LANG_COOKIE, portalFormat, portalText } from "@/lib/i18n/portal";
import type { Lang } from "@/lib/language";
import { portalHref } from "@/lib/portal-host";
import { cn } from "@/lib/utils";

export type PortalMe = { name: string; email: string; organizationName: string; seesAllCompanyTickets: boolean };

type PortalContextValue = {
  /** "" auf dem eigenen Host des Portals, sonst "/portal" (Entwicklung und Tests) bzw. der Pfad der Vorschau. */
  prefix: string;
  me: PortalMe | null;
  /** Sprache des Portals (Deutsch oder Englisch). */
  lang: Lang;
  /** Vorschau für Mitarbeiter: nur lesen, keine Abmeldung, Anmeldung der Mitarbeiter bei abgelaufener Sitzung. */
  readOnly?: boolean;
};

const PortalContext = React.createContext<PortalContextValue>({ prefix: "", me: null, lang: "DE" });

export function PortalProvider({ prefix, me, lang, readOnly = false, children }: PortalContextValue & { children: React.ReactNode }) {
  const value = React.useMemo(() => ({ prefix, me, lang, readOnly }), [prefix, me, lang, readOnly]);
  return (
    <PortalContext.Provider value={value}>
      <div lang={lang === "EN" ? "en" : "de"} className="contents">
        {children}
      </div>
    </PortalContext.Provider>
  );
}

/** Pfade des Portals aus Sicht des Browsers und der angemeldete Ansprechpartner. */
export function usePortal() {
  const { prefix, me, readOnly = false } = React.useContext(PortalContext);
  return React.useMemo(
    () => ({ prefix, me, readOnly, href: (path: string) => portalHref(path, prefix), loginPath: readOnly ? "/login" : portalHref("/anmelden", prefix) }),
    [prefix, me, readOnly],
  );
}

/** Texte und Formate in der Sprache des Portals. `override`: Sprache außerhalb des Providers (Anmeldung, Umfrage). */
export function usePortalText(override?: Lang) {
  const { lang: contextLang } = React.useContext(PortalContext);
  const lang = override ?? contextLang;
  return React.useMemo(() => ({ lang, t: portalText(lang), fmt: portalFormat(lang) }), [lang]);
}

/** Speichert die Wahl der Sprache (ein Jahr, nur für das Portal) und lädt die Seite in der neuen Sprache. */
export function useSetPortalLanguage() {
  const router = useRouter();
  return React.useCallback(
    (lang: Lang) => {
      const secure = window.location.protocol === "https:" ? "; Secure" : "";
      document.cookie = `${PORTAL_LANG_COOKIE}=${lang === "EN" ? "en" : "de"}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
      router.refresh();
    },
    [router],
  );
}

/** Umschalter „DE | EN“ (Kopfband, Anmeldung, Umfrage). */
export function PortalLanguageSwitch({ lang, className }: { lang: Lang; className?: string }) {
  const setLanguage = useSetPortalLanguage();
  const t = portalText(lang);
  return (
    <div role="group" aria-label={t.shell.language} className={cn("inline-flex items-center rounded-full bg-white/10 p-0.5 text-[12px] font-semibold", className)}>
      {(["DE", "EN"] as const).map((value) => (
        <button
          key={value}
          type="button"
          lang={value === "EN" ? "en" : "de"}
          aria-pressed={lang === value}
          title={value === lang ? undefined : t.shell.switchToTitle}
          onClick={() => value !== lang && setLanguage(value)}
          className={cn("rounded-full px-2 py-1 transition-colors pointer-coarse:px-3 pointer-coarse:py-1.5", lang === value ? "bg-white text-band" : "text-band-ink-2 hover:text-band-ink")}
        >
          {value}
        </button>
      ))}
    </div>
  );
}
