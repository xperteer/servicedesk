"use client";

import { BookOpen, ChevronDown, Sparkles, ThumbsDown, ThumbsUp, Ticket as TicketIcon, WandSparkles, X } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { toast } from "sonner";
import type { RichTextEditorHandle } from "@/components/common/editor";
import { Button } from "@/components/ui/button";
import { Input, Label, NativeSelect } from "@/components/ui/input";
import { ErrorNote, Spinner } from "@/components/ui/misc";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger, Popover, PopoverContent, PopoverTrigger } from "@/components/ui/overlays";
import { useCopilotDraft, useCopilotRewrite, useCopilotStatus, useDraftFeedback, type CopilotDraftDto } from "@/lib/client/ai";
import { showError } from "@/lib/client/queries";
import { LANGUAGE_LABEL } from "@/lib/language";
import { cn } from "@/lib/utils";
import type { DRAFT_LANGUAGES, DRAFT_TONES, REWRITE_MODES } from "@/modules/ai/copilot-schema";

/**
 * Copilot im Antwort-Editor (docs/AI.md, Abschnitt „Copilot“): „Entwurf mit KI“ mit Ton, Sprache und Wunsch zum Inhalt,
 * „Umschreiben“ des markierten Textes und – unter dem Editor – die Grundlage des Entwurfs mit Rückmeldung.
 * Alles hier ist ein Vorschlag: Der Entwurf steht im Editor, gesendet wird erst, wenn der Mitarbeiter sendet.
 */

type Tone = (typeof DRAFT_TONES)[number];
type DraftLanguage = (typeof DRAFT_LANGUAGES)[number];
type RewriteMode = (typeof REWRITE_MODES)[number];

const TONES: { value: Tone; label: string }[] = [
  { value: "FACTUAL", label: "Sachlich" },
  { value: "FRIENDLY", label: "Freundlich" },
  { value: "SHORT", label: "Kurz" },
];
const TONE_LABEL: Record<Tone, string> = { FACTUAL: "sachlich", FRIENDLY: "freundlich", SHORT: "kurz" };
const REWRITES: { value: RewriteMode; label: string }[] = [
  { value: "SHORTER", label: "Kürzer" },
  { value: "FRIENDLIER", label: "Freundlicher" },
  { value: "FORMAL", label: "Formeller" },
  { value: "ENGLISH", label: "Ins Englische" },
];

const toolbarButton = "ml-1 flex h-7 items-center gap-1 rounded px-1.5 text-[12px] text-ink-2 hover:bg-black/5 hover:text-ink disabled:opacity-45 disabled:hover:bg-transparent data-[state=open]:bg-black/5 dark:hover:bg-white/10 dark:data-[state=open]:bg-white/10 pointer-coarse:h-10";

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Umgeschriebener Klartext als HTML für den Editor: eine Zeile bleibt Text im Absatz, Leerzeilen trennen Absätze. */
export function rewrittenTextToHtml(text: string): string {
  const paragraphs = text.trim().split(/\n{2,}/);
  if (paragraphs.length === 1 && !paragraphs[0]!.includes("\n")) return escapeHtml(paragraphs[0]!);
  return paragraphs.map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`).join("");
}

/** Zustand des Copilots für ein Ticket: ob er benutzbar ist und warum nicht. */
export function useCopilot(ticketNumber: number, enabled: boolean) {
  const status = useCopilotStatus(ticketNumber, enabled);
  const data = status.data;
  // Ohne eingeschaltete KI erscheint der Copilot gar nicht (wie das Analyse-Panel).
  const hidden = !data || (!data.availability.ok && data.availability.code === "disabled");
  const blockedReason = !data ? null : !data.canUse ? "Nur offene Tickets, für die Sie Antworten schreiben dürfen." : data.availability.ok ? null : data.availability.message;
  return { status: data, hidden, blockedReason };
}

/**
 * „Entwurf mit KI“: Schaltfläche in der Werkzeugleiste mit den Optionen als Popover. `open`/`onOpenChange` sind
 * steuerbar, damit auch das Panel „KI-Analyse“ die Optionen öffnen kann.
 */
export function CopilotDraftButton({
  ticketNumber,
  open,
  onOpenChange,
  onDraft,
}: {
  ticketNumber: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDraft: (draft: CopilotDraftDto) => void;
}) {
  const { status, hidden, blockedReason } = useCopilot(ticketNumber, true);
  const draft = useCopilotDraft(ticketNumber);
  const [tone, setTone] = React.useState<Tone>("FACTUAL");
  const [language, setLanguage] = React.useState<DraftLanguage>("AUTO");
  const [instruction, setInstruction] = React.useState("");
  const instructionId = React.useId();
  const languageId = React.useId();
  if (hidden) return null;

  const create = () =>
    draft.mutate(
      { tone, language, instruction: instruction.trim() || null },
      {
        onSuccess: (result) => {
          onOpenChange(false);
          onDraft(result);
        },
      },
    );

  return (
    <Popover open={open && !blockedReason} onOpenChange={(o) => onOpenChange(o && !blockedReason)}>
      <PopoverTrigger asChild>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          disabled={Boolean(blockedReason)}
          title={blockedReason ?? "Antwortentwurf mit KI erstellen (nur als Entwurf – gesendet wird nichts)"}
          aria-label="Entwurf mit KI"
          aria-expanded={open}
          data-blocked={blockedReason ? "true" : undefined}
          className={cn(toolbarButton, "font-medium text-violet hover:text-violet")}
        >
          <Sparkles className="size-3.5" /> <span className="max-sm:hidden">Entwurf mit KI</span>
          <span className="sm:hidden">KI</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" side="top" className="w-[min(22rem,calc(100vw-1.5rem))] p-3.5" aria-label="Optionen für den KI-Entwurf">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            create();
          }}
          className="space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 font-semibold">
              <Sparkles className="size-4 text-violet" aria-hidden /> Entwurf mit KI
            </p>
            <span className="rounded bg-violet-soft px-1.5 py-px text-[10px] font-medium text-violet">KI-Vorschlag</span>
          </div>
          <fieldset>
            <legend className="mb-1 text-[12px] font-medium text-ink-2">Ton</legend>
            <div role="radiogroup" aria-label="Ton" className="inline-flex rounded-md border border-line bg-surface-2 p-0.5">
              {TONES.map((t) => (
                <button
                  key={t.value}
                  type="button"
                  role="radio"
                  aria-checked={tone === t.value}
                  onClick={() => setTone(t.value)}
                  className={cn("rounded px-2.5 py-1 text-[12px] font-medium pointer-coarse:py-2", tone === t.value ? "bg-surface text-ink shadow-sm" : "text-ink-2 hover:text-ink")}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </fieldset>
          <div>
            <Label htmlFor={languageId}>Sprache</Label>
            <NativeSelect id={languageId} value={language} onChange={(e) => setLanguage(e.target.value as DraftLanguage)} className="w-full">
              <option value="AUTO">Automatisch{status ? ` (${LANGUAGE_LABEL[status.autoLanguage]})` : ""}</option>
              <option value="DE">Deutsch</option>
              <option value="EN">Englisch</option>
            </NativeSelect>
            {language === "AUTO" ? <p className="mt-1 text-[11px] text-ink-3">Automatisch: in der Sprache der letzten Nachricht des Kunden.</p> : null}
          </div>
          <div>
            <Label htmlFor={instructionId}>
              Anweisung <span className="font-normal text-ink-3">(optional)</span>
            </Label>
            <Input id={instructionId} value={instruction} onChange={(e) => setInstruction(e.target.value)} maxLength={500} placeholder="z. B. Lösung über Benutzer entsperren erklären" />
          </div>
          <p className="text-[11px] leading-snug text-ink-3">
            Grundlage: öffentlicher Verlauf dieses Tickets, die KI-Analyse, gelöste Tickets dieses Kunden und freigegebene Wissensartikel. Interne Notizen werden nicht übermittelt. Der Entwurf kommt in den Editor – gesendet wird nichts.
          </p>
          <ErrorNote error={draft.error} />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              Abbrechen
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={draft.isPending}>
              {draft.isPending ? (
                <>
                  <Spinner className="size-3.5" /> Entwurf wird erstellt …
                </>
              ) : (
                "Entwurf erstellen"
              )}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

/** „Umschreiben“: markierten Text kürzer, freundlicher, formeller oder auf Englisch – ersetzt nur die Markierung. */
export function RewriteMenu({ ticketNumber, editorRef }: { ticketNumber: number; editorRef: React.RefObject<RichTextEditorHandle | null> }) {
  const { hidden, blockedReason } = useCopilot(ticketNumber, true);
  const rewrite = useCopilotRewrite(ticketNumber);
  const [selection, setSelection] = React.useState<{ from: number; to: number; text: string } | null>(null);
  const pending = React.useRef<RewriteMode | null>(null);
  if (hidden) return null;

  const run = (mode: RewriteMode) => {
    const range = selection;
    if (!range) return;
    rewrite.mutate(
      { text: range.text, mode },
      {
        onSuccess: (result) => {
          editorRef.current?.replaceRange(range, rewrittenTextToHtml(result.text));
          toast.success("Markierten Text umgeschrieben – bitte prüfen");
        },
        onError: showError,
      },
    );
  };

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        // Die Markierung beim Öffnen merken: Das Menü nimmt dem Editor den Fokus.
        if (open) setSelection(editorRef.current?.getSelection() ?? null);
      }}
    >
      <DropdownMenuTrigger asChild>
        <button type="button" disabled={Boolean(blockedReason) || rewrite.isPending} title={blockedReason ?? "Markierten Text mit KI umschreiben"} aria-label="Umschreiben" className={toolbarButton}>
          {rewrite.isPending ? <Spinner className="size-3.5" /> : <WandSparkles className="size-3.5" />} <span className="max-sm:hidden">Umschreiben</span> <ChevronDown className="size-3" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-60"
        onCloseAutoFocus={(e) => {
          if (pending.current === null) return;
          e.preventDefault();
          const mode = pending.current;
          pending.current = null;
          run(mode);
        }}
      >
        <DropdownMenuLabel>{selection ? "Markierten Text umschreiben" : "Zuerst Text im Editor markieren"}</DropdownMenuLabel>
        {REWRITES.map((r) => (
          <DropdownMenuItem key={r.value} disabled={!selection} onSelect={() => (pending.current = r.value)}>
            <WandSparkles /> {r.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function sourceHref(source: CopilotDraftDto["usedSources"][number]): string {
  return source.type === "ticket" ? `/tickets/${source.number}` : `/knowledge/${source.number}`;
}

/**
 * Unter dem Editor: woraus der Entwurf entstand („Grundlage: Artikel …, Ticket #…“, mit Links), was der Mitarbeiter
 * vor dem Senden prüfen sollte, und die Rückmeldung 👍/👎. Ist der Entwurf (noch) nicht im Editor, lässt er sich einfügen.
 */
export function DraftInfo({
  ticketNumber,
  draft,
  inserted,
  prepared = false,
  onInsert,
  onDismiss,
}: {
  ticketNumber: number;
  draft: CopilotDraftDto;
  inserted: boolean;
  /** Vorab vom Worker erstellt (liegt beim Öffnen bereit). */
  prepared?: boolean;
  onInsert: () => void;
  onDismiss: () => void;
}) {
  const feedback = useDraftFeedback(ticketNumber);
  const [rating, setRating] = React.useState<"UP" | "DOWN" | null>(null);
  return (
    <section aria-label="Grundlage des KI-Entwurfs" data-testid="draft-info" className="mt-1.5 rounded-md border border-violet/25 bg-violet-soft/40 px-2.5 py-1.5 text-[12px]">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className="inline-flex items-center gap-1 font-medium text-violet">
          <Sparkles className="size-3.5" aria-hidden /> {prepared && !inserted ? "KI-Entwurf liegt bereit" : "KI-Entwurf"}
        </span>
        <span className="text-ink-3">
          {LANGUAGE_LABEL[draft.language]}, {TONE_LABEL[draft.tone]} · Sicherheit {Math.round(draft.confidence * 100)} %{inserted ? " · bitte prüfen und selbst senden" : ""}
        </span>
        <span className="ml-auto flex items-center gap-0.5" role="group" aria-label="Rückmeldung zum Entwurf">
          {(["UP", "DOWN"] as const).map((value) => {
            const Icon = value === "UP" ? ThumbsUp : ThumbsDown;
            const active = rating === value;
            return (
              <button
                key={value}
                type="button"
                aria-pressed={active}
                aria-label={value === "UP" ? "Entwurf hilfreich" : "Entwurf nicht hilfreich"}
                title={value === "UP" ? "Hilfreich" : "Nicht hilfreich"}
                disabled={feedback.isPending}
                onClick={() =>
                  feedback.mutate(
                    { draftId: draft.id, rating: value },
                    {
                      onSuccess: () => {
                        setRating(value);
                        toast.success("Danke für die Rückmeldung");
                      },
                      onError: showError,
                    },
                  )
                }
                className={cn("flex size-6 items-center justify-center rounded hover:bg-surface pointer-coarse:size-9", active ? "text-violet" : "text-ink-3")}
              >
                <Icon className={cn("size-3.5", active && "fill-current")} />
              </button>
            );
          })}
          <button type="button" onClick={onDismiss} aria-label="Hinweis zum Entwurf schließen" title="Schließen" className="flex size-6 items-center justify-center rounded text-ink-3 hover:bg-surface hover:text-ink pointer-coarse:size-9">
            <X className="size-3.5" />
          </button>
        </span>
      </div>
      <p className="mt-0.5 text-ink-2" data-testid="draft-sources">
        <span className="text-ink-3">Grundlage:</span>{" "}
        {draft.usedSources.length ? (
          draft.usedSources.map((s, i) => (
            <React.Fragment key={s.id}>
              {i ? ", " : ""}
              <Link href={sourceHref(s)} className="inline-flex items-center gap-0.5 text-accent hover:underline" title={s.title}>
                {s.type === "ticket" ? <TicketIcon className="size-3" aria-hidden /> : <BookOpen className="size-3" aria-hidden />}
                {s.type === "ticket" ? `Ticket #${s.number}` : `Artikel „${s.title}“`}
              </Link>
            </React.Fragment>
          ))
        ) : (
          <span>Verlauf dieses Tickets{" "}– keine passenden gelösten Tickets oder Wissensartikel.</span>
        )}
      </p>
      {draft.openQuestions.length ? (
        <div className="mt-0.5 text-ink-2">
          <span className="text-ink-3">Vor dem Senden prüfen:</span>
          <ul className="ml-4 list-disc">
            {draft.openQuestions.map((q, i) => (
              <li key={i}>{q}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {!inserted ? (
        <Button size="sm" variant={prepared ? "primary" : "secondary"} className="mt-1" onClick={onInsert}>
          {prepared ? "Entwurf einfügen" : "Entwurf unter dem Text einfügen"}
        </Button>
      ) : null}
    </section>
  );
}
