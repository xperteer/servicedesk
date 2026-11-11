"use client";

import { PanelToggle, useSidebarOpen, useStoredFlag } from "./sidebar-state";
import { BookOpen, Check, ChevronRight, EyeOff, MessageSquarePlus, RefreshCw, Sparkles, ThumbsDown, ThumbsUp } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { toast } from "sonner";
import { CategoryLabel, PriorityMark, StatusBadge } from "@/components/common/badges";
import { Snippet } from "@/components/common/snippet";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/misc";
import type { TicketPriority } from "@/generated/prisma/enums";
import { useMeta } from "@/lib/client/queries";
import { useAnalysisFeedback, useApplySuggestion, useRequestAnalysis, useSimilar, useTicketAnalysis, type TicketAnalysisDto } from "@/lib/client/ai";
import { showError, type TicketDto } from "@/lib/client/queries";
import { formatDateTime, formatRelative } from "@/lib/format";
import { AI_PROVIDER_LABEL } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { useCopilot } from "./copilot";

/**
 * Rechte Spalte der Ticketansicht: „KI-Analyse“ (Vorschläge zum Übernehmen) und „Ähnliche Tickets & Wissen“.
 * Alles hier ist ausdrücklich als KI-Vorschlag gekennzeichnet; wirksam wird nur, was ein Mitarbeiter übernimmt.
 */

const URGENCY_LABEL: Record<string, string> = { LOW: "gering", MEDIUM: "mittel", HIGH: "hoch", CRITICAL: "kritisch" };
const FACT_LABEL: Record<string, string> = { DEVICE: "Gerät", USER: "Benutzer", ERROR_MESSAGE: "Fehlermeldung", SOFTWARE: "Software", SYSTEM: "System", OTHER: "Sonstiges" };

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Rückfragen als Entwurf für die öffentliche Antwort (im Editor bearbeitbar, nicht gesendet). */
export function questionsToHtml(questions: string[]): string {
  return `<p>Für die weitere Bearbeitung benötigen wir noch folgende Angaben:</p><ul>${questions.map((q) => `<li>${escape(q)}</li>`).join("")}</ul>`;
}

type Analysis = NonNullable<TicketAnalysisDto["analysis"]>;
type Result = NonNullable<Analysis["result"]>;

/** Begründung der KI – nur mit eingeschalteten Einzelheiten, damit die Spalte kurz bleibt. */
const DetailsContext = React.createContext(false);

function Reason({ children }: { children: React.ReactNode }) {
  return React.useContext(DetailsContext) ? <p className="mt-0.5 text-[12px] text-ink-3">{children}</p> : null;
}

function AppliedMark({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-1 text-[12px] text-ok">
      <Check className="size-3.5" aria-hidden /> {label}
    </span>
  );
}

function sourceHref(source: Analysis["sources"][number]): string {
  return source.kind === "ticket" ? `/tickets/${source.number}` : `/knowledge/${source.number}`;
}

function SuggestionBody({ ticket, data, analysis, result, onInsertQuestions }: { ticket: TicketDto; data: TicketAnalysisDto; analysis: Analysis; result: Result; onInsertQuestions: (html: string) => void }) {
  const apply = useApplySuggestion(ticket.number);
  const feedback = useAnalysisFeedback(ticket.number);
  const writable = data.canRequest && ticket.status !== "CLOSED";
  const sources = new Map(analysis.sources.map((s) => [s.ref, s]));
  const categoryApplied = result.category.id !== null && ticket.category?.id === result.category.id;
  const priorityApplied = ticket.priority === result.priority.value;
  const run = (field: "category" | "priority") =>
    apply.mutate({ analysisId: analysis.id, field }, { onSuccess: () => toast.success(field === "category" ? "Kategorie übernommen" : "Priorität übernommen"), onError: showError });

  // Kurzfassung als Vorgabe: Zusammenfassung, Vorschläge und Rückfragen. Begründungen, erkannte Angaben, Ursachen und
  // Quellen erscheinen erst mit „Einzelheiten“ (je Benutzer und Gerät gemerkt).
  const [details, setDetails] = useStoredFlag("sd.ticket-sidebar.ai-details", false);
  const extra = result.facts.length + result.possibleCauses.length + analysis.sources.length;

  return (
    <DetailsContext.Provider value={details}>
    <div className="space-y-3">
      <p className="text-[13px] leading-relaxed" data-testid="ai-summary">
        {result.summary}
      </p>

      <dl className="space-y-2.5">
        <div>
          <dt className="text-[11px] font-medium tracking-wide text-ink-3 uppercase">Kategorie</dt>
          <dd className="mt-0.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              {result.category.id && result.category.name ? <CategoryLabel category={{ name: result.category.name, color: result.category.color ?? "slate" }} /> : <span className="text-ink-3">kein Vorschlag</span>}
              {result.category.id && result.category.name ? (
                categoryApplied ? (
                  <AppliedMark label="gesetzt" />
                ) : (
                  <Button size="sm" disabled={!writable || apply.isPending} onClick={() => run("category")}>
                    Kategorie übernehmen
                  </Button>
                )
              ) : null}
            </div>
            <Reason>{result.category.reasoning}</Reason>
          </dd>
        </div>
        <div>
          <dt className="text-[11px] font-medium tracking-wide text-ink-3 uppercase">Priorität</dt>
          <dd className="mt-0.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <PriorityMark priority={result.priority.value as TicketPriority} />
              {priorityApplied ? (
                <AppliedMark label="gesetzt" />
              ) : (
                <Button size="sm" disabled={!writable || apply.isPending} onClick={() => run("priority")}>
                  Priorität übernehmen
                </Button>
              )}
            </div>
            <Reason>{result.priority.reasoning}</Reason>
          </dd>
        </div>
        <div>
          <dt className="text-[11px] font-medium tracking-wide text-ink-3 uppercase">Dringlichkeit</dt>
          <dd className="mt-0.5">
            {URGENCY_LABEL[result.urgency.level] ?? result.urgency.level}
            <Reason>{result.urgency.reasoning}</Reason>
          </dd>
        </div>
      </dl>

      {details && result.facts.length ? (
        <div>
          <h3 className="text-[11px] font-medium tracking-wide text-ink-3 uppercase">Erkannte Angaben</h3>
          <ul className="mt-1 space-y-0.5 text-[12px]">
            {result.facts.map((fact, i) => (
              <li key={i} className="wrap-anywhere">
                <span className="text-ink-3">{FACT_LABEL[fact.kind] ?? fact.kind}:</span> {fact.value}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {result.missingInformation.length ? (
        <div>
          <h3 className="text-[11px] font-medium tracking-wide text-ink-3 uppercase">Fehlende Informationen</h3>
          <ul className="mt-1 list-disc space-y-1 pl-4 text-[12px]">
            {result.missingInformation.map((item, i) => (
              <li key={i}>
                {item.question}
                {details ? <span className="block text-ink-3">{item.reasoning}</span> : null}
              </li>
            ))}
          </ul>
          {ticket.status !== "CLOSED" ? (
            <Button
              size="sm"
              className="mt-1.5"
              disabled={!data.canRequest}
              onClick={() => {
                onInsertQuestions(questionsToHtml(result.missingInformation.map((m) => m.question)));
                // Nur zur Auswertung vermerken – am Ticket ändert sich nichts.
                apply.mutate({ analysisId: analysis.id, field: "questions" });
                toast.success("Rückfragen in die Antwort übernommen – bitte prüfen und selbst senden");
              }}
            >
              <MessageSquarePlus /> Rückfragen in Antwort übernehmen
            </Button>
          ) : null}
        </div>
      ) : null}

      {details && result.possibleCauses.length ? (
        <div>
          <h3 className="text-[11px] font-medium tracking-wide text-ink-3 uppercase">Mögliche Ursachen</h3>
          <ul className="mt-1 space-y-1.5 text-[12px]">
            {result.possibleCauses.map((cause, i) => (
              <li key={i}>
                <span className="font-medium">{cause.hypothesis}</span>
                <span className="block text-ink-3">{cause.reasoning}</span>
                {cause.sourceRefs.length ? (
                  <span className="mt-0.5 flex flex-wrap gap-1">
                    {cause.sourceRefs.map((ref) => {
                      const source = sources.get(ref);
                      return source ? (
                        <Link key={ref} href={sourceHref(source)} className="rounded bg-surface-2 px-1 text-[11px] text-accent hover:underline" title={source.title}>
                          {source.kind === "ticket" ? `#${source.number}` : `Wissen ${source.number}`}
                        </Link>
                      ) : null;
                    })}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {details && analysis.sources.length ? (
        <div>
          <h3 className="text-[11px] font-medium tracking-wide text-ink-3 uppercase">Berücksichtigte Quellen</h3>
          <ul className="mt-1 space-y-0.5 text-[12px]" aria-label="Quellen der Analyse">
            {analysis.sources.map((source) => (
              <li key={source.ref} className="truncate">
                <Link href={sourceHref(source)} className="text-accent hover:underline">
                  {source.kind === "ticket" ? `#${source.number}` : `Wissen ${source.number}`}
                </Link>{" "}
                <span className="text-ink-2">{source.title}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <button
        type="button"
        onClick={() => setDetails(!details)}
        aria-expanded={details}
        data-testid="ai-details-toggle"
        className="-ml-1 inline-flex items-center gap-1 rounded px-1 text-[12px] font-medium text-ink-2 hover:text-ink"
      >
        <ChevronRight className={cn("size-3.5 transition-transform", details && "rotate-90")} aria-hidden />
        {details ? "Einzelheiten ausblenden" : extra > 0 ? "Begründungen, Angaben und Quellen anzeigen" : "Begründungen anzeigen"}
      </button>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2 text-[11px] text-ink-3">
        <span title={analysis.finishedAt ? formatDateTime(analysis.finishedAt) : undefined}>
          Sicherheit {Math.round(result.confidence * 100)} % · {analysis.provider ? (AI_PROVIDER_LABEL[analysis.provider] ?? analysis.provider) : ""} · {formatRelative(analysis.finishedAt ?? analysis.createdAt)}
        </span>
        <span className="flex items-center gap-0.5" role="group" aria-label="Rückmeldung zur Analyse">
          {(["UP", "DOWN"] as const).map((rating) => {
            const active = analysis.myFeedback?.rating === rating;
            const Icon = rating === "UP" ? ThumbsUp : ThumbsDown;
            return (
              <button
                key={rating}
                type="button"
                aria-pressed={active}
                aria-label={rating === "UP" ? "Hilfreich" : "Nicht hilfreich"}
                title={rating === "UP" ? "Hilfreich" : "Nicht hilfreich"}
                disabled={feedback.isPending}
                onClick={() => feedback.mutate({ analysisId: analysis.id, rating }, { onSuccess: () => toast.success("Danke für die Rückmeldung"), onError: showError })}
                className={cn("flex size-6 items-center justify-center rounded hover:bg-surface-2", active ? "text-violet" : "text-ink-3")}
              >
                <Icon className={cn("size-3.5", active && "fill-current")} />
              </button>
            );
          })}
        </span>
      </div>
    </div>
    </DetailsContext.Provider>
  );
}

/** Panel „KI-Analyse“. Ohne eingeschaltete KI und ohne frühere Analyse wird es nicht angezeigt. */
/** KI-Analyse im Ticket für diesen Benutzer ausgeblendet (auf diesem Gerät); umschaltbar in der Kopfzeile des Tickets. */
export function useAnalysisHidden(): [boolean, (hidden: boolean) => void] {
  const userId = useMeta().data?.me.id ?? "";
  return useStoredFlag(`sd.ticket-sidebar.analyse-hidden.${userId}`, false);
}

export function AnalysisPanel({ ticket, onInsertQuestions, onCopilot }: { ticket: TicketDto; onInsertQuestions: (html: string) => void; onCopilot?: () => void }) {
  const query = useTicketAnalysis(ticket.number);
  const [open, setOpen] = useSidebarOpen("analyse");
  // Ausgeblendet nur für diesen Benutzer (auf diesem Gerät) – dann ganz ohne Platz; einblenden über „Weitere Aktionen“.
  const [hidden, setHidden] = useAnalysisHidden();
  const request = useRequestAnalysis(ticket.number);
  const copilot = useCopilot(ticket.number, Boolean(onCopilot) && ticket.status !== "CLOSED");
  const data = query.data;
  if (!data) return null;
  const analysis = data.analysis;
  if (!analysis && !data.availability.ok && data.availability.code === "disabled") return null;
  if (hidden) return null;
  const pending = analysis?.status === "PENDING";
  const blocked = !data.availability.ok ? data.availability : null;

  return (
    <section aria-labelledby="ai-panel-title" className="border-b border-line px-4 py-3.5" data-testid="ai-panel">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 id="ai-panel-title" className="flex items-center gap-1.5 font-semibold">
          <Sparkles className="size-4 text-violet" aria-hidden /> KI-Analyse
          <span className="rounded bg-violet-soft px-1.5 py-px text-[10px] font-medium text-violet">KI-Vorschlag</span>
        </h2>
        {data.canRequest ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={pending || request.isPending || Boolean(blocked)}
            title={blocked?.message}
            onClick={() => request.mutate(undefined, { onError: showError })}
          >
            <RefreshCw /> {analysis ? "Analyse erneut ausführen" : "Analyse ausführen"}
          </Button>
        ) : null}
        <button type="button" onClick={() => setHidden(true)} aria-label="KI-Analyse ausblenden" title="Für Sie ausblenden – wieder einblenden über „Weitere Aktionen“ (…) oben im Ticket" className="flex size-6 shrink-0 items-center justify-center rounded text-ink-3 hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent">
          <EyeOff className="size-4" aria-hidden />
        </button>
        <PanelToggle open={open} onToggle={() => setOpen(!open)} controls="ai-panel-body" label="KI-Analyse" />
      </div>

      <div id="ai-panel-body" hidden={!open}>
      {blocked ? (
        <p role="note" className="mb-2 rounded-md bg-surface-2 px-2.5 py-1.5 text-[12px] text-ink-2" data-testid="ai-blocked">
          {blocked.message}
        </p>
      ) : null}

      {!analysis ? (
        <p className="text-[12px] text-ink-3">
          {data.availability.ok ? (data.autoAnalysis ? "Noch keine Analyse – neue Tickets werden automatisch analysiert." : "Noch keine Analyse.") : "Für dieses Ticket gibt es keine Analyse."}
        </p>
      ) : pending ? (
        <p className="flex items-center gap-2 text-ink-2" role="status">
          <Spinner /> {analysis.startedAt ? "Analyse läuft …" : "Analyse wartet auf den Hintergrunddienst …"}
        </p>
      ) : analysis.status === "FAILED" ? (
        <p className="text-[12px] text-danger" role="alert">
          Analyse fehlgeschlagen: {analysis.error ?? "unbekannter Fehler"}
        </p>
      ) : analysis.result ? (
        <SuggestionBody ticket={ticket} data={data} analysis={analysis} result={analysis.result} onInsertQuestions={onInsertQuestions} />
      ) : null}
      {analysis && data.versions > 1 ? <p className="mt-1.5 text-[11px] text-ink-3">Version {analysis.version} von {data.versions}</p> : null}
      {onCopilot && ticket.status !== "CLOSED" && !copilot.hidden ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-line pt-2.5">
          <Button size="sm" disabled={Boolean(copilot.blockedReason)} title={copilot.blockedReason ?? "Antwortentwurf im Editor erstellen – gesendet wird nichts"} onClick={onCopilot} data-testid="ai-panel-copilot">
            <Sparkles className="text-violet" /> Entwurf mit KI
          </Button>
          <span className="text-[11px] text-ink-3">Antwortentwurf mit Analyse und Quellen</span>
        </div>
      ) : null}
      </div>
    </section>
  );
}

/** Panel „Ähnliche Tickets & Wissen“: hybride Suche (Volltext + Embedding des Tickets) im eigenen Kundenumfang. */
export function SimilarPanel({ ticket }: { ticket: TicketDto }) {
  const [open, setOpen] = useSidebarOpen("aehnlich");
  // Eingeklappt wird nicht gesucht – die hybride Suche ist die teuerste Abfrage der Ticketansicht.
  const similar = useSimilar(ticket.number, open);
  const data = similar.data;
  return (
    <section aria-labelledby="similar-title" className="border-t border-line px-4 py-3.5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 id="similar-title" className="font-semibold">
          Ähnliche Tickets &amp; Wissen
        </h2>
        <PanelToggle open={open} onToggle={() => setOpen(!open)} controls="similar-body" label="Ähnliche Tickets" />
      </div>
      <div id="similar-body" hidden={!open}>
      {similar.isLoading ? <Spinner /> : null}
      {data && data.items.length === 0 ? <p className="text-[12px] text-ink-3">Nichts Ähnliches gefunden.</p> : null}
      {data?.items.length ? (
        <ul className="space-y-2" data-testid="similar-list">
          {data.items.map((item) =>
            item.kind === "ticket" ? (
              <li key={`t-${item.id}`}>
                <Link href={`/tickets/${item.number}`} className="group block rounded-md hover:bg-surface-2/70">
                  <span className="flex items-center gap-1.5">
                    <span className="tnum shrink-0 text-[12px] text-ink-3">#{item.number}</span>
                    <span className="min-w-0 flex-1 truncate font-medium group-hover:text-accent">{item.subject}</span>
                    <StatusBadge status={item.status} />
                  </span>
                  {!item.sameCustomer ? <span className="block text-[11px] text-ink-3">anderer Kunde: {item.organizationName}</span> : null}
                  {item.resolution ? (
                    <span className="mt-1 block rounded border-l-2 border-ok bg-ok-soft/60 px-2 py-1 text-[12px] text-ink-2" data-testid="similar-resolution">
                      <span className="font-medium text-ok">Lösung{item.resolution.code ? ` · ${item.resolution.code}` : ""}</span>
                      {item.resolution.text ? <span className="line-clamp-3 block whitespace-pre-line">{item.resolution.text}</span> : null}
                    </span>
                  ) : item.snippet ? (
                    <Snippet text={item.snippet} />
                  ) : null}
                </Link>
              </li>
            ) : (
              <li key={`a-${item.id}`}>
                <Link href={`/knowledge/${item.number}`} className="group block rounded-md hover:bg-surface-2/70">
                  <span className="flex items-center gap-1.5">
                    <BookOpen className="size-3.5 shrink-0 text-ink-3" aria-hidden />
                    <span className="min-w-0 flex-1 truncate font-medium group-hover:text-accent">{item.title}</span>
                  </span>
                  <span className="block text-[11px] text-ink-3">Wissensartikel{item.organizationName ? ` · ${item.organizationName}` : " · allgemein"}</span>
                  {item.snippet ? <Snippet text={item.snippet} /> : null}
                </Link>
              </li>
            ),
          )}
        </ul>
      ) : null}
      {data ? <p className="mt-2 text-[11px] text-ink-3">{data.semantic ? "Volltext und inhaltliche Ähnlichkeit (KI-Suchindex)." : "Nur Volltextsuche – für dieses Ticket gibt es (noch) keinen Eintrag im KI-Suchindex."}</p> : null}
      </div>
    </section>
  );
}
