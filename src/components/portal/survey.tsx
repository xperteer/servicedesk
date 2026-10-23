"use client";

import { CheckCircle2 } from "lucide-react";
import * as React from "react";
import type { SatisfactionRating } from "@/generated/prisma/enums";
import { toError } from "@/lib/client/api";
import { SATISFACTION_EMOJI, SATISFACTION_LABEL, SATISFACTION_ORDER } from "@/lib/labels";
import { cn } from "@/lib/utils";

/** Was Seite und Portal von einer Umfrage kennen (Antwort von `GET`/`POST` der Umfrage-API). */
export type SurveyViewDto = {
  state: "open" | "changeable" | "final" | "expired";
  changeableUntil: string | null;
  rating: SatisfactionRating | null;
  feedback: string | null;
  ticket: { reference: string; subject: string };
};

const dayFmt = new Intl.DateTimeFormat("de-DE", { day: "numeric", month: "long", year: "numeric" });

const TONE: Record<SatisfactionRating, string> = {
  SATISFIED: "peer-checked:border-ok peer-checked:bg-ok-soft peer-checked:text-ok",
  NEUTRAL: "peer-checked:border-ink-2 peer-checked:bg-surface-2 peer-checked:text-ink",
  UNSATISFIED: "peer-checked:border-danger peer-checked:bg-danger-soft peer-checked:text-danger",
};

/**
 * Bewertung abgeben bzw. ändern – öffentliche Seite (`/umfrage/<Token>`) und Kundenportal. Die Vorauswahl aus dem Link
 * wird nur angezeigt; gespeichert wird erst mit „Bewertung senden“ (POST an `action`).
 */
export function SurveyForm({ initial, preselect, action, compact = false }: { initial: SurveyViewDto; preselect?: SatisfactionRating | null; action: string; compact?: boolean }) {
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
      setError("Bitte wählen Sie eine Bewertung.");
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
      setError(err instanceof Error ? err.message : "Die Bewertung konnte nicht gespeichert werden.");
    } finally {
      setPending(false);
    }
  };

  if (view.state === "expired") {
    return <p className="text-ink-2">Diese Umfrage ist abgelaufen. Vielen Dank für Ihr Interesse – bei Fragen melden Sie sich gern jederzeit beim Support.</p>;
  }

  if (!editing && view.rating) {
    return (
      <div role="status" aria-live="polite">
        <p className="flex items-start gap-2 text-[16px] font-medium">
          <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-ok" aria-hidden />
          {justSaved ? "Vielen Dank für Ihre Bewertung!" : "Ihre Bewertung ist gespeichert."}
        </p>
        <p className="mt-2 text-ink-2">
          Sie haben angegeben: <span className="font-medium text-ink">{SATISFACTION_EMOJI[view.rating]} {SATISFACTION_LABEL[view.rating]}</span>
        </p>
        {view.feedback ? <p className="mt-1 text-ink-2 whitespace-pre-line wrap-anywhere">„{view.feedback}“</p> : null}
        {view.state === "changeable" && view.changeableUntil ? (
          <p className="mt-3 text-[14px] text-ink-3">
            Sie können Ihre Bewertung bis zum {dayFmt.format(new Date(view.changeableUntil))} ändern.{" "}
            <button type="button" onClick={() => setEditing(true)} className="font-medium text-accent underline-offset-2 hover:underline">
              Bewertung ändern
            </button>
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <form onSubmit={submit} noValidate>
      <fieldset>
        <legend className={cn("font-medium", compact ? "text-[15px]" : "text-[17px]")}>Wie zufrieden sind Sie mit der Lösung?</legend>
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
                <span className="text-[14px] font-medium">{SATISFACTION_LABEL[r]}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <label className="mt-4 block">
        <span className="text-[14px] font-medium">
          Möchten Sie uns noch etwas mitteilen? <span className="font-normal text-ink-3">(freiwillig)</span>
        </span>
        <textarea
          value={feedback}
          onChange={(e) => setFeedback(e.target.value)}
          maxLength={2000}
          rows={compact ? 3 : 4}
          className="mt-1.5 block w-full rounded-lg border border-line-strong bg-surface px-3 py-2 text-[15px] outline-none focus:border-accent focus:ring-2 focus:ring-accent/25"
          placeholder="Was war gut, was können wir besser machen?"
        />
      </label>
      {error ? (
        <p role="alert" className="mt-2 text-[14px] text-danger">
          {error}
        </p>
      ) : null}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending} className="inline-flex h-11 items-center justify-center rounded-lg bg-accent px-5 text-[15px] font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-60 max-sm:w-full">
          {pending ? "Wird gesendet …" : "Bewertung senden"}
        </button>
        {view.rating && view.state === "changeable" ? (
          <button type="button" onClick={() => setEditing(false)} className="text-[14px] text-ink-2 hover:text-ink max-sm:w-full">
            Abbrechen
          </button>
        ) : null}
      </div>
    </form>
  );
}
