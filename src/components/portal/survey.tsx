"use client";

import { CheckCircle2 } from "lucide-react";
import * as React from "react";
import type { SatisfactionRating } from "@/generated/prisma/enums";
import { toError } from "@/lib/client/api";
import { SATISFACTION_EMOJI, SATISFACTION_ORDER } from "@/lib/labels";
import type { Lang } from "@/lib/language";
import { cn } from "@/lib/utils";
import { usePortalText } from "./context";

/** Was Seite und Portal von einer Umfrage kennen (Antwort von `GET`/`POST` der Umfrage-API). */
export type SurveyViewDto = {
  state: "open" | "changeable" | "final" | "expired";
  changeableUntil: string | null;
  rating: SatisfactionRating | null;
  feedback: string | null;
  ticket: { reference: string; subject: string };
};

const TONE: Record<SatisfactionRating, string> = {
  SATISFIED: "peer-checked:border-ok peer-checked:bg-ok-soft peer-checked:text-ok",
  NEUTRAL: "peer-checked:border-ink-2 peer-checked:bg-surface-2 peer-checked:text-ink",
  UNSATISFIED: "peer-checked:border-danger peer-checked:bg-danger-soft peer-checked:text-danger",
};

/**
 * Bewertung abgeben bzw. ändern – öffentliche Seite (`/umfrage/<Token>`) und Kundenportal. Die Vorauswahl aus dem Link
 * wird nur angezeigt; gespeichert wird erst mit „Bewertung senden“ (POST an `action`). `lang`: Sprache außerhalb des
 * Portals (öffentliche Seite), sonst die des Portals.
 */
export function SurveyForm({ initial, preselect, action, compact = false, lang }: { initial: SurveyViewDto; preselect?: SatisfactionRating | null; action: string; compact?: boolean; lang?: Lang }) {
  const { t: all, fmt, lang: activeLang } = usePortalText(lang);
  const t = all.survey;
  const [view, setView] = React.useState(initial);
  const [rating, setRating] = React.useState<SatisfactionRating | null>(preselect ?? initial.rating);
  const [feedback, setFeedback] = React.useState(initial.feedback ?? "");
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [justSaved, setJustSaved] = React.useState(false);
  const [editing, setEditing] = React.useState(initial.state === "open");
  const name = React.useId();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rating) {
      setError(t.chooseRating);
      return;
    }
    setPending(true);
    setError(null);
    try {
      const res = await fetch(action, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ rating, feedback: feedback.trim() || null }) });
      if (!res.ok) throw await toError(res);
      setView((await res.json()) as SurveyViewDto);
      setJustSaved(true);
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : t.saveFailed);
    } finally {
      setPending(false);
    }
  };

  if (view.state === "expired") {
    return <p className="text-ink-2">{t.expired}</p>;
  }

  if (!editing && view.rating) {
    return (
      <div role="status" aria-live="polite">
        <p className="flex items-start gap-2 text-[16px] font-medium">
          <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-ok" aria-hidden />
          {justSaved ? t.thanks : t.saved}
        </p>
        <p className="mt-2 text-ink-2">
          {t.youSaid} <span className="font-medium text-ink">{SATISFACTION_EMOJI[view.rating]} {t.rating[view.rating]}</span>
        </p>
        {view.feedback ? <p className="mt-1 text-ink-2 whitespace-pre-line wrap-anywhere">{activeLang === "EN" ? `“${view.feedback}”` : `„${view.feedback}“`}</p> : null}
        {view.state === "changeable" && view.changeableUntil ? (
          <p className="mt-3 text-[14px] text-ink-3">
            {t.changeUntil(fmt.longDay(view.changeableUntil))}{" "}
            <button type="button" onClick={() => setEditing(true)} className="font-medium text-accent underline-offset-2 hover:underline">
              {t.change}
            </button>
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <form onSubmit={submit} noValidate>
      <fieldset>
        <legend className={cn("font-medium", compact ? "text-[15px]" : "text-[17px]")}>{t.question}</legend>
        <div className="mt-3 grid grid-cols-3 gap-2 sm:gap-3">
          {SATISFACTION_ORDER.map((r) => (
            <label key={r} className="relative">
              <input type="radio" name={name} value={r} checked={rating === r} onChange={() => setRating(r)} className="peer sr-only" />
              <span
                className={cn(
                  "flex cursor-pointer flex-col items-center gap-1 rounded-xl border-2 border-line bg-surface px-1 py-3 text-center text-ink-2 transition-colors select-none hover:border-line-strong peer-focus-visible:ring-2 peer-focus-visible:ring-accent/40",
                  compact ? "py-2.5" : "sm:py-4",
                  TONE[r],
                )}
              >
                <span className={cn("leading-none", compact ? "text-[26px]" : "text-[32px] sm:text-[40px]")} aria-hidden>
                  {SATISFACTION_EMOJI[r]}
                </span>
                <span className="text-[14px] font-medium">{t.rating[r]}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <label className="mt-4 block">
        <span className="text-[14px] font-medium">
          {t.comment} <span className="font-normal text-ink-3">{t.optional}</span>
        </span>
        <textarea
          value={feedback}
          onChange={(e) => setFeedback(e.target.value)}
          maxLength={2000}
          rows={compact ? 3 : 4}
          className="mt-1.5 block w-full rounded-lg border border-line-strong bg-surface px-3 py-2 text-[15px] outline-none focus:border-accent focus:ring-2 focus:ring-accent/25"
          placeholder={t.commentPlaceholder}
        />
      </label>
      {error ? (
        <p role="alert" className="mt-2 text-[14px] text-danger">
          {error}
        </p>
      ) : null}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending} className="inline-flex h-11 items-center justify-center rounded-lg bg-accent px-5 text-[15px] font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-60 max-sm:w-full">
          {pending ? t.sending : t.submit}
        </button>
        {view.rating && view.state === "changeable" ? (
          <button type="button" onClick={() => setEditing(false)} className="text-[14px] text-ink-2 hover:text-ink max-sm:w-full">
            {t.cancel}
          </button>
        ) : null}
      </div>
    </form>
  );
}
