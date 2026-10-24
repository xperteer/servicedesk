"use client";

import type * as React from "react";
import type { Lang } from "@/lib/language";
import { cn } from "@/lib/utils";

/**
 * Umschalter „Deutsch | Englisch (optional)“ über Texten mit Sprachfassungen (Signatur, Eingangsbestätigung, Umfrage,
 * Antwortvorlagen). Deutsch ist Pflicht; ohne englische Fassung gilt für englischsprachige Kunden die deutsche.
 */
export function LanguageTabs({ value, onChange, hasEnglish, label }: { value: Lang; onChange: (lang: Lang) => void; hasEnglish: boolean; label: string }) {
  const tabs: { lang: Lang; text: string }[] = [
    { lang: "DE", text: "Deutsch" },
    { lang: "EN", text: "Englisch (optional)" },
  ];
  return (
    <div role="tablist" aria-label={label} className="mb-2 inline-flex rounded-md border border-line bg-surface-2 p-0.5">
      {tabs.map((t) => (
        <button
          key={t.lang}
          type="button"
          role="tab"
          aria-selected={value === t.lang}
          onClick={() => onChange(t.lang)}
          className={cn("inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-[12px] font-medium pointer-coarse:py-2", value === t.lang ? "bg-surface text-ink shadow-sm" : "text-ink-2 hover:text-ink")}
        >
          {t.text}
          {t.lang === "EN" ? <span className={cn("size-1.5 rounded-full", hasEnglish ? "bg-ok" : "bg-line-strong")} aria-label={hasEnglish ? "englische Fassung vorhanden" : "keine englische Fassung"} /> : null}
        </button>
      ))}
    </div>
  );
}

/** Hinweis im Reiter „Englisch“. */
export function EnglishFallbackNote({ children }: { children: React.ReactNode }) {
  return <p className="mb-2 text-[12px] text-ink-3">{children}</p>;
}
