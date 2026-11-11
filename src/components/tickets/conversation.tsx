"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Bot, CalendarClock, ChevronDown, ChevronRight, FileText, Forward, Lock, MailCheck, MessageSquareReply, PhoneIncoming, Reply, Zap } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { RichTextEditor, type RichTextEditorHandle } from "@/components/common/editor";
import { RichHtml } from "@/components/common/rich-html";
import { MailMessageDialog } from "@/components/mail/mail-message";
import { RecipientField, type RecipientFieldHandle } from "@/components/mail/recipient-field";
import { InboundMailLine, OutboundMailLine } from "@/components/mail/timeline-mail";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Checkbox } from "@/components/ui/input";
import { Avatar, ErrorNote, Skeleton } from "@/components/ui/misc";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/overlays";
import type { SatisfactionRating, TicketStatus } from "@/generated/prisma/enums";
import { ApiError, apiFetch } from "@/lib/client/api";
import { useConsumePreparedDraft, usePreparedDraft, type CopilotDraftDto } from "@/lib/client/ai";
import { useReplyTemplates, useTicketMail } from "@/lib/client/mail";
import { invalidateTicket, qk, showError, useAddComment, useCan, useMentionable, useMeta, type TicketDto, type TimelineDto } from "@/lib/client/queries";
import { greetingHtml, isOnlyGreeting, personalizeDraftGreeting } from "@/lib/greeting";
import { LANGUAGE_LABEL, type Lang } from "@/lib/language";
import { useWorkspace, type MailDraft } from "@/lib/client/store";
import { PHONE_MEDIA_QUERY, useMediaQuery } from "@/lib/client/viewport";
import { formatBytes, formatDate, formatDateTime, formatMinutes, formatRelative } from "@/lib/format";
import { AUDIT_FIELD_LABEL, LINK_LABEL, PRIORITY_LABEL, SATISFACTION_EMOJI, SATISFACTION_LABEL, STATUS_LABEL, CHANNEL_LABEL } from "@/lib/labels";
import { formatMegabytes, summarizeRecipients, validateRecipients } from "@/lib/mail-ui";
import { formatSendAt, schedulePresets } from "@/lib/schedule-presets";
import { splitSignature, type SignatureRule } from "@/lib/signature";
import { cn } from "@/lib/utils";
import type { CommentKind, CreateCommentInput } from "@/modules/tickets/schemas";
import { AttachButton, AttachmentList, PendingFileChips, type PendingFile } from "./attachments";
import { CopilotDraftButton, DraftInfo, RewriteMenu } from "./copilot";
import { ForwardComposer } from "./forward-composer";
import { useResolutionGuard } from "./resolution";
import type { TypingKind } from "./presence";
import { ScheduleDialog, ScheduledReplyCard, type ScheduledDraft } from "./scheduled-reply";

type CommentDto = TimelineDto["comments"][number];
type EventDto = TimelineDto["events"][number];

// ───────────────────────────── Verlauf ─────────────────────────────

/** Systemnotiz zu einer eingegangenen E-Mail (Unzustellbarkeitsbericht): Der Bericht selbst lässt sich ansehen. */
function SystemMailLink({ messageId }: { messageId: string }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="shrink-0 rounded font-medium text-accent hover:underline">
        Bericht anzeigen
      </button>
      <MailMessageDialog messageId={messageId} open={open} onOpenChange={setOpen} />
    </>
  );
}

/**
 * Automatische Eingangsbestätigung: eine öffentliche Nachricht des Systems, die per E-Mail an den Absender ging.
 * Kompakt dargestellt – der Text ist ein Standardtext und lässt sich bei Bedarf aufklappen.
 */
function AcknowledgementMessage({ comment, ticketNumber, canWrite }: { comment: CommentDto; ticketNumber: number; canWrite: boolean }) {
  const mail = comment.mail;
  const [open, setOpen] = React.useState(false);
  // Zufriedenheitsumfrage nach dem Lösen: gleiche Darstellung, eigene Überschrift (die Links im Text enthalten kein Token).
  const survey = mail?.direction === "OUTBOUND" && mail.survey;
  const title = survey ? "Zufriedenheitsumfrage gesendet" : "Eingangsbestätigung";
  return (
    <li className="flex gap-3" data-visibility="PUBLIC" data-delivery={survey ? "survey" : "acknowledgement"}>
      <span className="mt-0.5 flex size-[30px] shrink-0 items-center justify-center rounded-full bg-surface-2 text-ink-3" aria-hidden>
        <MailCheck className="size-4" />
      </span>
      <article className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-3.5 py-2" aria-label={title}>
        <header className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="font-semibold">{title}</span>
          <span className="text-[12px] text-ink-3" title={survey ? "Automatisch nach dem Lösen an den Ansprechpartner gesendet. Zählt nicht als Antwort; die Bewertung steht rechts unter „Zufriedenheit“." : "Automatisch gesendet, weil aus der E-Mail des Kunden ein neues Ticket entstanden ist. Zählt nicht als Antwort."}>
            automatisch per E-Mail
          </span>
          <time className="ml-auto text-[12px] text-ink-3" dateTime={comment.createdAt} title={formatDateTime(comment.createdAt)}>
            {formatRelative(comment.createdAt)}
          </time>
        </header>
        {mail?.direction === "OUTBOUND" ? <OutboundMailLine mail={mail} ticketNumber={ticketNumber} canRetry={canWrite} /> : null}
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="inline-flex items-center gap-0.5 rounded text-[12px] text-ink-2 hover:text-ink">
          {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />} {survey ? "Text der Umfrage" : "Text der Bestätigung"}
        </button>
        {/* Das HTML wurde beim Speichern serverseitig bereinigt (sanitizeRichText). */}
        {open ? <RichHtml html={comment.bodyHtml} className="mt-1.5 text-ink-2" /> : null}
      </article>
    </li>
  );
}

/**
 * Nachricht einer Regel: automatische Erinnerung an den Kunden („Automatisch gesendet (Regel „…“)“, mit Stand des
 * Versands) oder interne Notiz der Regel.
 */
function RuleMessage({ comment, ticketNumber, canWrite }: { comment: CommentDto; ticketNumber: number; canWrite: boolean }) {
  const mail = comment.mail;
  const internal = comment.visibility === "INTERNAL";
  const heading = internal ? `Regel „${comment.rule!.name}“` : `Automatisch gesendet (Regel „${comment.rule!.name}“)`;
  return (
    <li className="flex gap-3" data-visibility={comment.visibility} data-rule={comment.rule!.name}>
      <span className="mt-0.5 flex size-[30px] shrink-0 items-center justify-center rounded-full bg-surface-2 text-ink-2" aria-hidden>
        <Bot className="size-4" />
      </span>
      <article className={cn("min-w-0 flex-1 rounded-lg border px-3.5 py-2.5", internal ? "border-note-line bg-note" : "border-line bg-surface")} aria-label={heading}>
        <header className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="font-semibold wrap-anywhere">{heading}</span>
          {internal ? (
            <span className="inline-flex items-center gap-1 text-[12px] font-medium text-note-ink">
              <Lock className="size-3" /> Interne Notiz
            </span>
          ) : (
            <span className="text-[12px] text-ink-3" title="Von einer Regel ohne Prüfung durch einen Mitarbeiter an den Ansprechpartner gesendet. Zählt nicht als Antwort.">
              an den Kunden · per E-Mail
            </span>
          )}
          <time className="ml-auto text-[12px] text-ink-3" dateTime={comment.createdAt} title={formatDateTime(comment.createdAt)}>
            {formatRelative(comment.createdAt)}
          </time>
        </header>
        {!internal && mail?.direction === "OUTBOUND" ? <OutboundMailLine mail={mail} ticketNumber={ticketNumber} canRetry={canWrite} /> : null}
        {/* Das HTML wurde beim Speichern serverseitig bereinigt (sanitizeRichText). */}
        <RichHtml html={comment.bodyHtml} />
      </article>
    </li>
  );
}

function Message({ comment, ticketNumber, canWrite, signatureRule, staffSignatureAnchor, fresh = false }: { comment: CommentDto; ticketNumber: number; canWrite: boolean; signatureRule: SignatureRule | null; staffSignatureAnchor: string | null; fresh?: boolean }) {
  const mail = comment.mail;
  if (comment.rule) return <RuleMessage comment={comment} ticketNumber={ticketNumber} canWrite={canWrite} />;
  if (comment.authorType === "SYSTEM" && comment.visibility === "PUBLIC") {
    return <AcknowledgementMessage comment={comment} ticketNumber={ticketNumber} canWrite={canWrite} />;
  }
  // Systemnotizen sind meist einzeilig („… zusammengeführt“) und erscheinen als Trennlinie; mehrzeilige (z. B. die
  // Beschreibung eines Tickets aus dem Monitoring) als interne Notiz des Systems.
  if (comment.authorType === "SYSTEM" && (comment.bodyHtml.match(/<p>/g) ?? []).length <= 1) {
    return (
      <li className="flex items-center gap-3 py-1 text-[12px] text-ink-3">
        <span className="h-px flex-1 bg-line" />
        <span dangerouslySetInnerHTML={{ __html: comment.bodyHtml.replace(/<\/?p>/g, "") }} />
        {mail?.direction === "INBOUND" ? <SystemMailLink messageId={mail.messageId} /> : null}
        <span className="shrink-0">{formatRelative(comment.createdAt)}</span>
        <span className="h-px flex-1 bg-line" />
      </li>
    );
  }
  if (comment.forward) return <ForwardMessage comment={comment} ticketNumber={ticketNumber} canWrite={canWrite} staffSignatureAnchor={staffSignatureAnchor} fresh={fresh} />;
  const internal = comment.visibility === "INTERNAL";
  const fromCustomer = comment.authorType === "CONTACT";
  const byMail = mail?.direction === "INBOUND";
  // Öffentliche Antwort eines Mitarbeiters ohne E-Mail: steht nur im Ticket, der Kunde hat sie nicht erhalten.
  const documentedOnly = !internal && !fromCustomer && !mail;
  const kindLabel = internal ? "Interne Notiz" : fromCustomer ? "Nachricht vom Kunden" : "Öffentliche Antwort";
  return (
    <li className={cn("flex gap-3", fresh && "sd-arrive")} data-comment-id={comment.id} data-fresh={fresh || undefined} data-visibility={comment.visibility} data-delivery={internal ? undefined : fromCustomer ? (byMail ? "mail" : "manual") : mail ? "mail" : "documented"}>
      <Avatar name={comment.authorName} src={comment.authorAvatarUrl} size={30} className="mt-0.5" />
      {/* Ohne Rahmen: Wer spricht, zeigt die Fläche – Kunde neutral, eigene Antwort leicht in der Akzentfarbe, Notiz bernstein. */}
      <article
        className={cn(
          "min-w-0 flex-1 rounded-xl px-4 py-3 [&_.rich-text]:text-[14px]",
          internal ? "border border-note-line bg-note" : fromCustomer ? "bg-surface" : "bg-[color-mix(in_oklab,var(--accent)_9%,var(--surface))]",
        )}
        aria-label={`${kindLabel} von ${comment.authorName}`}
      >
        <header className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="font-semibold">{comment.authorName}</span>
          {fresh ? <NewBadge /> : null}
          {internal ? (
            <span className="inline-flex items-center gap-1 text-[12px] font-medium text-note-ink">
              <Lock className="size-3" /> Interne Notiz
            </span>
          ) : fromCustomer ? (
            <span className="text-[12px] text-ink-3">{byMail ? "Kunde · per E-Mail" : "Kunde"}</span>
          ) : (
            <span className="text-[12px] text-ink-3">
              Öffentliche Antwort
              {documentedOnly ? (
                <span title="Diese Antwort steht nur im Ticket. Sie wurde nicht per E-Mail an den Kunden gesendet.">{" · nur dokumentiert"}</span>
              ) : (
                " · per E-Mail"
              )}
            </span>
          )}
          <time className="ml-auto text-[12px] text-ink-3" dateTime={comment.createdAt} title={formatDateTime(comment.createdAt)}>
            {formatRelative(comment.createdAt)}
          </time>
        </header>
        {!internal && mail?.direction === "INBOUND" ? <InboundMailLine mail={mail} /> : null}
        {!internal && mail?.direction === "OUTBOUND" ? <OutboundMailLine mail={mail} ticketNumber={ticketNumber} canRetry={canWrite} /> : null}
        {/* Das HTML wurde beim Speichern serverseitig bereinigt (sanitizeRichText bzw. sanitizeEmailHtml). */}
        {/* Kundennachrichten: gelerntes Muster des Kunden. Antworten und Notizen des Teams: die eigene Signatur (Postfach). */}
        <MailBody html={comment.bodyHtml} rule={fromCustomer ? signatureRule : { anchor: staffSignatureAnchor }} />
        <AttachmentList attachments={comment.attachments} className="mt-2.5" />
      </article>
    </li>
  );
}

/**
 * Text einer Kundennachricht. Die Signatur ist standardmäßig eingeklappt, damit der eigentliche Inhalt im Verlauf
 * sichtbar bleibt; ein Klick zeigt sie. Zitierte Vorgänger-E-Mails bleiben immer offen.
 */
function MailBody({ html, rule }: { html: string; rule: SignatureRule | null }) {
  const [open, setOpen] = React.useState(false);
  const parts = React.useMemo(() => splitSignature(html, rule), [html, rule]);
  if (!parts) return <RichHtml html={html} />;
  return (
    <>
      {parts.main ? <RichHtml html={parts.main} /> : null}
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} data-testid="signature-toggle" className="mt-1.5 inline-flex items-center gap-0.5 rounded text-[12px] text-ink-3 hover:text-ink">
        {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />} {open ? "Signatur ausblenden" : "Signatur anzeigen"}
      </button>
      {open ? <RichHtml html={parts.signature} className="mt-1 text-ink-3" /> : null}
      {parts.rest ? <RichHtml html={parts.rest} /> : null}
    </>
  );
}

/**
 * Weiterleitung an Dritte („Weitergeleitet an …“, mit Stand des Versands) bzw. Antwort eines Weiterleitungsempfängers
 * („Antwort von … (Weiterleitung)“). Beides ist intern – der Kunde sieht es nie; farblich wie interne Notizen abgesetzt.
 */
function ForwardMessage({ comment, ticketNumber, canWrite, staffSignatureAnchor, fresh = false }: { comment: CommentDto; ticketNumber: number; canWrite: boolean; staffSignatureAnchor: string | null; fresh?: boolean }) {
  const mail = comment.mail;
  const forward = comment.forward!;
  const outgoing = forward.kind === "FORWARD";
  const heading = outgoing ? `Weitergeleitet an ${forward.label}` : `Antwort von ${forward.label} (Weiterleitung)`;
  return (
    <li className={cn("flex gap-3", fresh && "sd-arrive")} data-comment-id={comment.id} data-fresh={fresh || undefined} data-visibility="INTERNAL" data-forward={forward.kind}>
      {outgoing ? (
        <Avatar name={comment.authorName} src={comment.authorAvatarUrl} size={30} className="mt-0.5" />
      ) : (
        <span className="mt-0.5 flex size-[30px] shrink-0 items-center justify-center rounded-full bg-surface-2 text-ink-2" aria-hidden>
          <Reply className="size-4" />
        </span>
      )}
      <article className="min-w-0 flex-1 rounded-lg border border-note-line bg-note px-3.5 py-2.5" aria-label={heading}>
        <header className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold">
            {outgoing ? <Forward className="size-3.5 shrink-0 text-note-ink" aria-hidden /> : null}
            <span className="wrap-anywhere">{heading}</span>
          </span>
          <span className="inline-flex items-center gap-1 text-[12px] font-medium text-note-ink" title="Nur für das Team sichtbar – nicht an den Kunden gesendet.">
            <Lock className="size-3" /> intern{outgoing ? ` · von ${comment.authorName}` : ""}
          </span>
          <time className="ml-auto text-[12px] text-ink-3" dateTime={comment.createdAt} title={formatDateTime(comment.createdAt)}>
            {formatRelative(comment.createdAt)}
          </time>
        </header>
        {mail?.direction === "OUTBOUND" ? <OutboundMailLine mail={mail} ticketNumber={ticketNumber} canRetry={canWrite} /> : null}
        {mail?.direction === "INBOUND" ? <InboundMailLine mail={mail} /> : null}
        {/* Das HTML wurde beim Speichern serverseitig bereinigt (sanitizeRichText bzw. sanitizeEmailHtml). */}
        <MailBody html={comment.bodyHtml} rule={{ anchor: staffSignatureAnchor }} />
        <AttachmentList attachments={comment.attachments} className="mt-2.5" />
      </article>
    </li>
  );
}

function describeValue(field: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "–";
  if (field === "status") return STATUS_LABEL[value as TicketStatus] ?? String(value);
  if (field === "priority") return PRIORITY_LABEL[value as keyof typeof PRIORITY_LABEL] ?? String(value);
  if (field === "channel") return CHANNEL_LABEL[value as keyof typeof CHANNEL_LABEL] ?? String(value);
  if (field === "dueAt" || field === "followUpAt") return formatDateTime(String(value));
  if (Array.isArray(value)) return value.length ? value.join(", ") : "–";
  return String(value);
}

function describeEvent(e: EventDto): string[] {
  const m = e.metadata ?? {};
  switch (e.action) {
    case "ticket.create":
      return ["hat das Ticket angelegt"];
    case "ticket.update": {
      const changes = Object.entries(e.changes ?? {}).map(([field, c]) => `${AUDIT_FIELD_LABEL[field] ?? field}: ${describeValue(field, c.from)} → ${describeValue(field, c.to)}`);
      // Übernahme eines Vorschlags der KI-Analyse durch den Mitarbeiter – als solche erkennbar.
      if (m.source === "ai_suggestion") return [...changes, "aus KI-Vorschlag übernommen"];
      if (m.source === "macro") return [...changes, `mit Makro „${String(m.macroName)}“`];
      return changes;
    }
    case "macro.apply":
      return [`hat das Makro „${String(m.macroName)}“ angewendet (nur Text)`];
    case "survey.respond":
      return [`Bewertung des Kunden: ${SATISFACTION_EMOJI[m.rating as SatisfactionRating] ?? ""} ${SATISFACTION_LABEL[m.rating as SatisfactionRating] ?? String(m.rating)}${m.previousRating ? " (geändert)" : ""}${m.via === "portal" ? " – im Kundenportal" : ""}`];
    case "rule.notify":
      return [`hat ${Number(m.recipients) === 1 ? "einen Mitarbeiter" : `${String(m.recipients)} Mitarbeiter`} benachrichtigt`];
    case "ticket.merge":
      return [m.role === "source" ? `hat dieses Ticket in #${String(m.targetNumber)} zusammengeführt` : `hat #${String(m.sourceNumber)} in dieses Ticket zusammengeführt`];
    case "ticket.link":
      return [`hat eine Verknüpfung angelegt (${LINK_LABEL[m.type as keyof typeof LINK_LABEL] ?? String(m.type)} #${String(m.otherNumber)})`];
    case "ticket.unlink":
      return [`hat die Verknüpfung zu #${String(m.otherNumber)} entfernt`];
    case "ticket.followup_due":
      return ["Wiedervorlage fällig"];
    case "ticket.auto_close":
      return ["Automatisch geschlossen"];
    case "ticket.delete":
      return [`hat das Ticket in den Papierkorb verschoben${m.purgeAt ? ` (endgültige Löschung am ${formatDate(String(m.purgeAt))})` : ""}`];
    case "ticket.restore":
      return [`hat das Ticket aus dem Papierkorb wiederhergestellt${m.unassigned ? ` (Zuweisung an ${String(m.unassigned)} aufgehoben – kein Zugriff mehr)` : ""}`];
    case "time_entry.create":
      return [`hat ${formatMinutes(Number(m.durationMinutes))} gebucht (${String(m.serviceType)})`];
    case "time_entry.approve":
      return [`hat eine Zeitbuchung über ${formatMinutes(Number(m.durationMinutes))} freigegeben`];
    case "remote.create":
      return [`hat eine Fernwartung angelegt (TeamViewer ${String(m.code)}${m.showInPortal ? ", Link im Kundenportal" : ""})`];
    case "remote.close":
      return [m.via === "teamviewer" ? `Fernwartung ${String(m.code)} in TeamViewer beendet` : `hat die Fernwartung ${String(m.code)} beendet`];
    case "remote.connected":
      return [`Fernwartung ${String(m.code)}: Kunde verbunden`];
    case "remote.ended":
      return [`Fernwartung ${String(m.code)}: Verbindung beendet${m.minutes ? ` nach ${formatMinutes(Number(m.minutes))}` : ""}${Number(m.connections) > 1 ? ` (${String(m.connections)} Verbindungen)` : ""}`];
    case "task.add": {
      const titles = Array.isArray(m.titles) ? (m.titles as string[]) : [];
      const n = Number(m.count) || titles.length;
      return [`hat ${n === 1 ? "eine Aufgabe" : `${n} Aufgaben`} hinzugefügt${m.source === "ai" ? " (KI-Vorschlag)" : ""}${titles.length ? `: ${titles.map((t) => `„${t}“`).join(", ")}${n > titles.length ? " …" : ""}` : ""}`];
    }
    case "task.done":
      return [`hat „${String(m.title)}“ erledigt`];
    case "task.reopen":
      return [`hat „${String(m.title)}“ wieder geöffnet`];
    case "mail.assign":
      return [`hat eine E-Mail von ${String(m.from ?? "unbekanntem Absender")} zugeordnet${m.result === "Neues Ticket" ? " (neues Ticket)" : ""}`];
    case "mail.retry":
      return [`hat eine E-Mail erneut in den Versand gestellt${m.recipients ? ` (an ${String(m.recipients)})` : ""}`];
    case "mail.delivery_failed":
      return [m.report ? `E-Mail nicht zugestellt (${String(m.report)})` : `E-Mail nicht gesendet${m.reason ? `: ${String(m.reason)}` : ""}`];
    default:
      return [e.action];
  }
}

function EventLine({ event }: { event: EventDto }) {
  const lines = describeEvent(event);
  if (lines.length === 0) return null;
  return (
    <li className="ml-[42px] flex gap-2 text-[12px] text-ink-3">
      <span className="mt-[7px] size-1.5 shrink-0 rounded-full bg-line-strong" aria-hidden />
      <span className="min-w-0 flex-1 wrap-anywhere">
        <span className="font-medium text-ink-2">{event.actorName}</span>{" "}
        {event.action === "ticket.update" ? "hat geändert: " : ""}
        {lines.join("; ")}
      </span>
      <time className="shrink-0" dateTime={event.at} title={formatDateTime(event.at)}>
        {formatRelative(event.at)}
      </time>
    </li>
  );
}

export function Timeline({ timeline, loading, ticketNumber, readOnly = false, onEditScheduled, signatureRule = null, staffSignatureAnchor = null }: { timeline: TimelineDto | undefined; loading: boolean; ticketNumber: number; readOnly?: boolean; onEditScheduled?: (draft: ScheduledDraft) => void; signatureRule?: SignatureRule | null; staffSignatureAnchor?: string | null }) {
  const [showEvents, setShowEvents] = React.useState(false);
  // Schreibgeschützt (Ticket im Papierkorb): kein „Erneut senden“.
  const canWrite = useCan("ticket.write") && !readOnly;
  const endRef = React.useRef<HTMLDivElement>(null);
  const count = (timeline?.comments.length ?? 0) + (timeline?.scheduled.length ?? 0);
  React.useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [count, showEvents]);
  // Ändert sich der Versandstand der jüngsten Antwort (z. B. „wird gesendet“ → „Gesendet“), wächst oder schrumpft
  // sie um eine Zeile: am Ende bleiben – aber nur, wenn der Verlauf dort steht, nicht beim Lesen älterer Nachrichten.
  const atEnd = React.useRef(true);
  const lastMail = timeline?.comments.at(-1)?.mail;
  const lastMailState = lastMail?.direction === "OUTBOUND" ? `${lastMail.status}/${lastMail.attempts}` : "";
  React.useEffect(() => {
    if (atEnd.current) endRef.current?.scrollIntoView({ block: "end" });
  }, [lastMailState]);

  const entries = React.useMemo(() => {
    if (!timeline) return [];
    const all: TimelineEntry[] = timeline.comments.map((comment) => ({ kind: "comment", at: comment.createdAt, comment }));
    // Was eine Regel getan hat, steht immer im Verlauf – übrige Änderungen nur mit „Änderungen anzeigen“.
    const events = showEvents ? timeline.events : timeline.events.filter((event) => event.metadata?.source === "rule");
    all.push(...events.map((event) => ({ kind: "event" as const, at: event.at, event })));
    return all.sort((a, b) => a.at.localeCompare(b.at));
  }, [timeline, showEvents]);

  return (
    <div
      className="scroll-thin min-h-0 flex-1 overflow-y-auto px-4 py-4 max-sm:px-3 max-sm:py-3"
      aria-label="Verlauf"
      onScroll={(e) => {
        const el = e.currentTarget;
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
      }}
    >
      {loading ? (
        <div className="space-y-4">
          <Skeleton className="h-24" />
          <Skeleton className="h-16" />
        </div>
      ) : (
        <>
          <div className="mb-3 flex justify-end">
            <label className="flex items-center gap-1.5 text-[12px] text-ink-2">
              <Checkbox checked={showEvents} onChange={(e) => setShowEvents(e.target.checked)} /> Änderungen anzeigen
            </label>
          </div>
          {timeline ? (
            <TimelineList timeline={timeline} entries={entries} ticketNumber={ticketNumber} canWrite={canWrite} signatureRule={signatureRule} staffSignatureAnchor={staffSignatureAnchor} onEditScheduled={onEditScheduled} />
          ) : null}
        </>
      )}
      <div ref={endRef} />
    </div>
  );
}

type TimelineEntry = { kind: "comment"; at: string; comment: CommentDto } | { kind: "event"; at: string; event: EventDto };

/** „Neu“ an einer gerade eingetroffenen Nachricht. */
function NewBadge() {
  return <span className="sd-new-badge rounded-full bg-accent px-2 py-px text-[11px] font-semibold text-accent-ink">Neu</span>;
}

/**
 * Liste des Verlaufs. Nachrichten anderer, die eintreffen, während das Ticket offen ist, erscheinen animiert und mit
 * „Neu“; dazu ein Hinweis unten rechts. Grundlage: die beim Öffnen geladenen Nachrichten (alles danach ist neu).
 */
function TimelineList({ timeline, entries, ticketNumber, canWrite, signatureRule, staffSignatureAnchor, onEditScheduled }: { timeline: TimelineDto; entries: TimelineEntry[]; ticketNumber: number; canWrite: boolean; signatureRule: SignatureRule | null; staffSignatureAnchor: string | null; onEditScheduled?: (draft: ScheduledDraft) => void }) {
  const meId = useMeta().data?.me.id;
  const [initial] = React.useState(() => new Set(timeline.comments.map((c) => c.id)));
  const announced = React.useRef(new Set<string>());
  const isFresh = (c: CommentDto) => !initial.has(c.id) && c.authorUserId !== meId && c.authorType !== "SYSTEM";
  React.useEffect(() => {
    for (const c of timeline.comments) {
      if (initial.has(c.id) || announced.current.has(c.id) || c.authorUserId === meId || c.authorType === "SYSTEM") continue;
      announced.current.add(c.id);
      const who = c.authorName;
      toast(c.authorType === "CONTACT" ? `Neue Nachricht von ${who}` : c.visibility === "INTERNAL" ? `Neue Notiz von ${who}` : `Neue Antwort von ${who}`, {
        description: `Ticket #${ticketNumber}`,
        duration: 6000,
        action: { label: "Anzeigen", onClick: () => document.querySelector(`[data-comment-id="${c.id}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" }) },
      });
    }
  }, [timeline, initial, meId, ticketNumber]);
  return (
    <ol className="space-y-3.5">
      {entries.map((entry) =>
        entry.kind === "comment" ? (
          <Message key={entry.comment.id} comment={entry.comment} ticketNumber={ticketNumber} canWrite={canWrite} signatureRule={signatureRule} staffSignatureAnchor={staffSignatureAnchor} fresh={isFresh(entry.comment)} />
        ) : (
          <EventLine key={entry.event.id} event={entry.event} />
        ),
      )}
      {/* Geplante Antworten („Später senden“) stehen am Ende – sie sind noch keine Nachrichten. */}
      {timeline.scheduled.map((reply) => <ScheduledReplyCard key={reply.id} reply={reply} ticketNumber={ticketNumber} onEdit={onEditScheduled} readOnly={!canWrite} />)}
    </ol>
  );
}

// ───────────────────────────── Antwortbereich ─────────────────────────────

/** Modus des Editors: die drei Nachrichtenarten und „Weiterleiten“ (an Dritte, eigener Editor). */
type ComposerKind = CommentKind | "FORWARD";

/** `short`: sichtbare Beschriftung auf dem Smartphone (der zugängliche Name bleibt `label`). */
const MODES: { kind: ComposerKind; label: string; short: string; icon: React.ComponentType<{ className?: string }>; placeholder: string }[] = [
  { kind: "PUBLIC_REPLY", label: "Öffentliche Antwort", short: "Antwort", icon: MessageSquareReply, placeholder: "Antwort an den Kunden schreiben …" },
  { kind: "INTERNAL_NOTE", label: "Interne Notiz", short: "Notiz", icon: Lock, placeholder: "Interne Notiz – für den Kunden nie sichtbar … (@ erwähnt Kollegen)" },
  { kind: "CUSTOMER_MESSAGE", label: "Kundennachricht", short: "Kundennachricht", icon: PhoneIncoming, placeholder: "Rückmeldung des Kunden festhalten (Telefonat, weitergeleitete E-Mail) …" },
  { kind: "FORWARD", label: "Weiterleiten", short: "Weiterleiten", icon: Forward, placeholder: "" },
];

const SUBMIT_AS: TicketStatus[] = ["OPEN", "PENDING", "WAITING_THIRD_PARTY", "ON_HOLD", "SOLVED"];

export type ComposerHandle = {
  focus: (kind: CommentKind) => void;
  /**
   * Fügt HTML als Entwurf ein – in eine öffentliche Antwort (z. B. Rückfragen der KI-Analyse, Text eines Makros) oder
   * eine interne Notiz. Gesendet wird nichts; abschicken muss der Mitarbeiter selbst.
   */
  insertDraft: (html: string, kind?: "PUBLIC_REPLY" | "INTERNAL_NOTE") => void;
  /** „Bearbeiten“ einer geplanten Antwort: Text, Empfänger und Anhänge zurück in den Editor (öffentliche Antwort). */
  loadScheduled: (draft: ScheduledDraft) => void;
  /** Öffnet die Optionen „Entwurf mit KI“ (öffentliche Antwort) – z. B. aus dem Panel „KI-Analyse“. */
  openCopilot: () => void;
};

/**
 * Menü „Vorlage“ in der Werkzeugleiste: fügt den Text einer Antwortvorlage an der Schreibmarke ein – in der Sprache der
 * E-Mail (englische Fassung, falls vorhanden; sonst die deutsche).
 */
function TemplateMenu({ templates, language, onInsert }: { templates: { id: string; name: string; bodyHtml: string; bodyHtmlEn: string | null }[]; language: Lang; onInsert: (html: string) => void }) {
  // Erst einfügen, wenn das Menü geschlossen ist – sonst holt das Menü den Fokus aus dem Editor zurück.
  const pending = React.useRef<string | null>(null);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" title="Antwortvorlage einfügen" className="ml-1 flex h-7 items-center gap-1 rounded px-1.5 text-[12px] text-ink-2 hover:bg-black/5 hover:text-ink data-[state=open]:bg-black/5 dark:hover:bg-white/10 dark:data-[state=open]:bg-white/10">
          <FileText className="size-3.5" /> Vorlage <ChevronDown className="size-3" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="max-h-72 w-64 overflow-y-auto"
        onCloseAutoFocus={(e) => {
          if (pending.current === null) return;
          e.preventDefault();
          onInsert(pending.current);
          pending.current = null;
        }}
      >
        <DropdownMenuLabel>Antwortvorlage einfügen{language === "EN" ? " (englisch, sonst deutsch)" : ""}</DropdownMenuLabel>
        {templates.map((t) => {
          const english = language === "EN" && Boolean(t.bodyHtmlEn);
          return (
            <DropdownMenuItem key={t.id} onSelect={() => (pending.current = english ? t.bodyHtmlEn! : t.bodyHtml)}>
              <span className="min-w-0 flex-1 truncate">{t.name}</span>
              {language === "EN" ? <span className="shrink-0 text-[10px] text-ink-3">{english ? "EN" : "DE"}</span> : null}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Integrierter Editor für Antworten und Notizen. Der Modus bestimmt die Sichtbarkeit;
 * interne Notizen sind farblich klar abgesetzt, damit nichts versehentlich an den Kunden geht.
 * Für öffentliche Antworten zeigt er vor dem Senden, ob und an wen eine E-Mail hinausgeht.
 */
export const Composer = React.forwardRef<
  ComposerHandle,
  { ticket: TicketDto; onMacro?: () => void; onTypingChange?: (kind: TypingKind) => void; /** Nach erfolgreichem Speichern bzw. Senden (Arbeitsmodus: weiter zum nächsten Ticket). */ onSent?: (kind: CreateCommentInput["kind"]) => void }
>(function Composer({ ticket, onMacro, onTypingChange, onSent }, ref) {
  const closed = ticket.status === "CLOSED";
  const draft = useWorkspace((s) => s.drafts[ticket.number]);
  const setDraft = useWorkspace((s) => s.setDraft);
  const mailDraft = useWorkspace((s) => s.mailDrafts[ticket.number]);
  const setMailDraft = useWorkspace((s) => s.setMailDraft);
  const [kindState, setKindState] = React.useState<ComposerKind>(draft?.kind ?? "PUBLIC_REPLY");
  // An geschlossenen Tickets sind nur interne Notizen möglich – unabhängig vom zuletzt gewählten Modus.
  const forwarding = !closed && kindState === "FORWARD";
  const kind: CommentKind = closed ? "INTERNAL_NOTE" : kindState === "FORWARD" ? "PUBLIC_REPLY" : kindState;
  const [html, setHtml] = React.useState(draft?.html ?? "");
  const [files, setFiles] = React.useState<PendingFile[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [ccOpen, setCcOpen] = React.useState(false);
  const [signatureOpen, setSignatureOpen] = React.useState(false);
  const editorRef = React.useRef<RichTextEditorHandle>(null);
  const [editorKey, setEditorKey] = React.useState(0);
  const resolutionGuard = useResolutionGuard(ticket);
  const toRef = React.useRef<RecipientFieldHandle>(null);
  const ccRef = React.useRef<RecipientFieldHandle>(null);
  const addComment = useAddComment(ticket.number);
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [scheduleOpen, setScheduleOpen] = React.useState(false);
  const [scheduling, setScheduling] = React.useState(false);
  const mode = MODES.find((m) => m.kind === kind)!;
  const activeKind: ComposerKind = forwarding ? "FORWARD" : kind;
  const internal = kind === "INTERNAL_NOTE";
  const isPublic = kind === "PUBLIC_REPLY";
  // Smartphone: Der Editor ist eingeklappt (eine Zeile über der Navigation), bis man zu schreiben beginnt –
  // sonst bliebe vom Verlauf kaum etwas sichtbar. Auch mit Entwurf lässt er sich einklappen, um im Verlauf
  // nachzulesen; Text und Anhänge bleiben erhalten (Entwurf im Speicher, der Editor übernimmt ihn beim Aufklappen).
  const phone = useMediaQuery(PHONE_MEDIA_QUERY);
  const [expanded, setExpanded] = React.useState(false);
  // Arbeitsplatz: Der Editor ist offen, lässt sich aber einklappen – dann gehört die ganze Höhe dem Verlauf.
  const [minimized, setMinimized] = React.useState(false);
  const collapsed = (phone ? !expanded : minimized) && !forwarding;
  const expand = React.useCallback(() => {
    setExpanded(true);
    setMinimized(false);
  }, []);
  /** Smartphone: nach unten wischen auf dem Griff klappt den Editor ein. */
  const swipeStart = React.useRef<number | null>(null);

  // ── E-Mail-Versand (nur öffentliche Antworten) ──
  const mailInfo = useTicketMail(ticket.number, !closed);
  // @Erwähnungen nur in internen Notizen: Mitarbeiter mit Zugriff auf den Kunden – vorab geladen, damit die Auswahl
  // nach „@“ sofort vollständig ist.
  const mentionable = useMentionable(ticket.number, true);
  const templates = useReplyTemplates(!closed);
  const info = mailInfo.data;
  const mailEnabled = info?.enabled ?? false;
  // Empfänger folgen den Vorgaben des Tickets, bis der Mitarbeiter sie ändert.
  const to = React.useMemo(() => mailDraft?.to ?? info?.defaultTo.map((a) => a.address) ?? [], [mailDraft?.to, info?.defaultTo]);
  const cc = React.useMemo(() => (mailDraft?.cc ?? info?.ccEmails ?? []).filter((a) => !to.includes(a)), [mailDraft?.cc, info?.ccEmails, to]);
  const wantsMail = mailDraft?.send ?? to.length > 0;
  const sendMail = isPublic && mailEnabled && wantsMail;
  const suggestions = React.useMemo(() => {
    const known = new Map((info?.suggestions ?? []).map((s) => [s.address, s]));
    for (const a of info?.defaultTo ?? []) if (!known.has(a.address)) known.set(a.address, a);
    return [...known.values()];
  }, [info?.suggestions, info?.defaultTo]);
  const showCc = ccOpen || cc.length > 0;
  // Sprache der E-Mail: die des ersten Empfängers, der Ansprechpartner des Kunden ist – sonst die des Ansprechpartners
  // des Tickets (wie beim Senden). Betreff-Präfix, Signatur und Vorlagen folgen ihr.
  const mailLanguage: Lang = (info && (to.map((a) => info.language.byAddress[a.toLowerCase()]).find(Boolean) ?? info.language.fallback)) || "DE";
  const subjectPreview = info?.language.previews[mailLanguage].subject ?? info?.subjectPreview ?? "";
  const signaturePreviewHtml = info?.language.previews[mailLanguage].signatureHtml ?? info?.signaturePreviewHtml ?? "";

  // ── Anrede (src/lib/greeting.ts): öffentliche Antworten beginnen mit der Anrede an den ersten Empfänger ──
  // Nur die Anrede gilt als leer: kein Entwurf, nicht sendbar. Neu gesetzt wird sie, wenn sich Empfänger, Sprache oder
  // Modus ändern und noch nichts geschrieben ist – nicht, nachdem der Mitarbeiter sie selbst gelöscht hat.
  const greetingInfo = info?.greeting;
  const greeting = React.useMemo(() => {
    if (!isPublic || closed || !greetingInfo?.enabled) return null;
    const first = to[0]?.toLowerCase();
    const set = first ? (greetingInfo.byAddress[first] ?? greetingInfo.generic) : (greetingInfo.ticketContact ?? greetingInfo.generic);
    return set[mailLanguage];
  }, [isPublic, closed, greetingInfo, to, mailLanguage]);
  const knownGreetings = React.useMemo(
    () => (greetingInfo ? [...Object.values(greetingInfo.byAddress), ...(greetingInfo.ticketContact ? [greetingInfo.ticketContact] : []), greetingInfo.generic].flatMap((g) => [g.DE, g.EN]) : []),
    [greetingInfo],
  );
  const onlyGreeting = isOnlyGreeting(html, knownGreetings);
  const [appliedGreeting, setAppliedGreeting] = React.useState<string | null>(null);
  if (greeting !== appliedGreeting) {
    setAppliedGreeting(greeting);
    const target = greeting ? greetingHtml(greeting) : "";
    if (onlyGreeting && html !== target) {
      setHtml(target);
      // Der Editor übernimmt den Inhalt nur beim Aufbau: neu aufbauen lassen.
      setEditorKey((k) => k + 1);
    }
  }
  const hasDraft = !onlyGreeting || files.length > 0;
  /** Entwurf der KI: allgemeine Anrede („Guten Tag,“) durch die persönliche ersetzen. */
  const personalize = (draftHtml: string) => (greeting ? personalizeDraftGreeting(draftHtml, greeting) : draftHtml);

  // ── Copilot (nur öffentliche Antworten) ──
  const [copilotOpen, setCopilotOpen] = React.useState(false);
  const [lastDraft, setLastDraft] = React.useState<{ draft: CopilotDraftDto; inserted: boolean; prepared?: boolean } | null>(null);
  // Vorab erstellter Entwurf (Einstellung „Antwortentwürfe vorab“): liegt beim Öffnen unter dem Editor bereit.
  const llmAvailable = useMeta().data?.ai.llm ?? false;
  const prepared = usePreparedDraft(ticket.number, llmAvailable && ticket.status !== "CLOSED" && ticket.deletedAt === null);
  const consumePrepared = useConsumePreparedDraft(ticket.number);
  const preparedDraft = prepared.data?.draft ?? null;
  React.useEffect(() => {
    if (preparedDraft && !lastDraft) setLastDraft({ draft: preparedDraft, inserted: false, prepared: true });
    // Nur beim Eintreffen eines (neuen) Vorab-Entwurfs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preparedDraft?.id]);
  const applyDraft = async (result: CopilotDraftDto) => {
    const editor = editorRef.current;
    if (!onlyGreeting && editor && !editor.isEmpty()) {
      const ok = await confirm({
        title: "Text im Editor durch den Entwurf ersetzen?",
        description: "Ihr bisheriger Text geht dabei verloren. Ohne Ersetzen bleibt Ihr Text stehen – den Entwurf können Sie unter dem Editor einfügen.",
        confirmLabel: "Text ersetzen",
      });
      if (!ok) {
        setLastDraft({ draft: result, inserted: false });
        return;
      }
    }
    editorRef.current?.setHtml(personalize(result.draftHtml));
    setLastDraft({ draft: result, inserted: true });
    toast.success("Entwurf eingefügt – bitte prüfen und selbst senden");
  };

  const updateMail = (patch: MailDraft) => {
    setError(null);
    setMailDraft(ticket.number, { ...mailDraft, ...patch });
  };
  // Wer Empfänger ändert, hat sich für den Versand entschieden: Die Wahl bleibt bestehen, auch wenn „An“ kurz leer ist.
  const setTo = (next: string[]) => updateMail({ to: next, send: wantsMail });
  const setCc = (next: string[]) => updateMail({ cc: next, send: wantsMail });

  // Anwesenheit: „schreibt eine Antwort …“ bzw. „… eine interne Notiz“, bis 15 s lang nichts mehr getippt wurde.
  const typingTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reportTyping = (active: boolean, forKind: CommentKind = kind) => {
    if (!onTypingChange) return;
    clearTimeout(typingTimer.current);
    const typing: TypingKind = !active ? null : forKind === "INTERNAL_NOTE" ? "note" : forKind === "PUBLIC_REPLY" ? "reply" : null;
    onTypingChange(typing);
    if (typing) typingTimer.current = setTimeout(() => onTypingChange(null), 15_000);
  };
  React.useEffect(() => () => clearTimeout(typingTimer.current), []);
  // Beginn des Entwurfs – Bezug der Kollisionserkennung („Neue Antwort von … seit Sie begonnen haben“).
  const startedAt = () => draft?.startedAt ?? new Date().toISOString();

  const setKind = (next: ComposerKind) => {
    setKindState(next);
    setError(null);
    // Weiterleitungen haben einen eigenen Editor; der Entwurf der Nachricht bleibt dabei unverändert erhalten.
    if (html && !isOnlyGreeting(html, knownGreetings) && next !== "FORWARD") setDraft(ticket.number, { kind: next, html, startedAt: startedAt() });
  };
  const onChange = (next: string) => {
    setHtml(next);
    setError(null);
    // Nur die Anrede ist noch kein Entwurf.
    const written = Boolean(next) && !isOnlyGreeting(next, knownGreetings);
    setDraft(ticket.number, written ? { kind, html: next, startedAt: startedAt() } : null);
    reportTyping(written);
  };

  React.useImperativeHandle(ref, () => ({
    focus: (next) => {
      // setKind (nicht nur der lokale Zustand): Der Modus wird mit dem Entwurf gespeichert, damit eine
      // als interne Notiz begonnene Nachricht nach einem Tabwechsel nicht als öffentliche Antwort zurückkehrt.
      if (!closed || next === "INTERNAL_NOTE") setKind(next);
      expand();
      requestAnimationFrame(() => editorRef.current?.focus());
    },
    insertDraft: (draftHtml, draftKind = "PUBLIC_REPLY") => {
      // Geschlossene Tickets nehmen nur noch interne Notizen an.
      if (closed && draftKind !== "INTERNAL_NOTE") return;
      setKind(draftKind);
      if (collapsed) {
        // Eingeklappt ist der Editor nicht vorhanden: Der Entwurf wird sein Anfangsinhalt.
        setHtml(draftHtml);
        setDraft(ticket.number, { kind: draftKind, html: draftHtml, startedAt: startedAt() });
        expand();
        return;
      }
      // Steht nur die Anrede im Editor, ersetzt eine Antwort sie (mit persönlicher Anrede statt „Guten Tag,“).
      const replace = draftKind === "PUBLIC_REPLY" && isOnlyGreeting(html, knownGreetings);
      requestAnimationFrame(() => (replace ? editorRef.current?.setHtml(personalize(draftHtml)) : editorRef.current?.insertHtml(draftHtml)));
    },
    loadScheduled: (scheduled) => {
      setKindState("PUBLIC_REPLY");
      setError(null);
      setHtml(scheduled.bodyHtml);
      setDraft(ticket.number, { kind: "PUBLIC_REPLY", html: scheduled.bodyHtml, startedAt: new Date().toISOString() });
      setMailDraft(ticket.number, scheduled.email ? { send: true, to: scheduled.email.to, cc: scheduled.email.cc } : { send: false });
      setFiles(scheduled.attachments.map((a) => ({ key: a.id, id: a.id, name: a.fileName, size: a.sizeBytes, status: "done" as const })));
      expand();
      // Der Editor übernimmt den Inhalt nur beim Aufbau: neu aufbauen lassen.
      setEditorKey((k) => k + 1);
    },
    openCopilot: () => {
      if (closed) return;
      setKind("PUBLIC_REPLY");
      expand();
      // Erst nach dem Aufbau der Werkzeugleiste öffnen (eingeklappter Editor auf dem Smartphone).
      requestAnimationFrame(() => requestAnimationFrame(() => setCopilotOpen(true)));
    },
  }));

  /** Smartphone: Editor aufklappen und gleich mit dem Schreiben beginnen. */
  const openAs = (next: ComposerKind) => {
    setKind(next);
    expand();
    if (next !== "FORWARD") requestAnimationFrame(() => requestAnimationFrame(() => editorRef.current?.focus()));
  };

  async function upload(added: File[]) {
    setError(null);
    for (const file of added) {
      const key = `${file.name}-${file.size}-${Date.now()}-${Math.random()}`;
      setFiles((prev) => [...prev, { key, name: file.name, size: file.size, status: "uploading" }]);
      const form = new FormData();
      form.set("file", file);
      form.set("ticketId", ticket.id);
      try {
        const res = await apiFetch<{ id: string }>("/api/v1/attachments", { method: "POST", body: form });
        setFiles((prev) => prev.map((f) => (f.key === key ? { ...f, status: "done", id: res.id } : f)));
      } catch (err) {
        setFiles((prev) => prev.map((f) => (f.key === key ? { ...f, status: "error", error: err instanceof Error ? err.message : "Fehler" } : f)));
      }
    }
  }

  function removeFile(file: PendingFile) {
    setError(null);
    setFiles((prev) => prev.filter((f) => f.key !== file.key));
    if (file.id) void apiFetch(`/api/v1/attachments/${file.id}`, { method: "DELETE" }).catch(() => undefined);
  }

  const uploading = files.some((f) => f.status === "uploading");
  const attachedBytes = files.filter((f) => f.status !== "error").reduce((sum, f) => sum + f.size, 0);
  const attachmentLimitBytes = (info?.limits.attachmentsMb ?? 0) * 1024 * 1024;
  // Zu groß für eine E-Mail: Der Server würde die Antwort ablehnen – hier schon vor dem Senden sichtbar.
  const attachmentsTooLarge = sendMail && attachedBytes > attachmentLimitBytes;
  // Solange nicht feststeht, ob eine E-Mail hinausgeht, wird keine öffentliche Antwort abgeschickt.
  const mailUndecided = isPublic && mailInfo.isLoading;
  const canSend = !onlyGreeting && !uploading && !addComment.isPending && !mailUndecided && !attachmentsTooLarge;

  /** Eingaben prüfen und die Nachricht zusammenstellen (`null`: Hinweis steht schon am Feld bzw. im Editor). */
  function buildPayload(setStatus?: TicketStatus): CreateCommentInput | null {
    if (!canSend) return null;
    setError(null);
    let email: { send: true; to: string[]; cc: string[] } | undefined;
    if (sendMail && info) {
      // Noch nicht bestätigten Text der Empfängerfelder übernehmen; Ungültiges meldet das Feld selbst.
      const toNow = toRef.current ? toRef.current.commitPending() : to;
      const ccNow = ccRef.current ? ccRef.current.commitPending() : cc;
      if (!toNow || !ccNow) return null;
      const problem = validateRecipients({ to: toNow, cc: ccNow }, { mailbox: info.mailbox, limits: info.limits });
      if (problem) {
        setError(problem);
        toRef.current?.focus();
        return null;
      }
      email = { send: true, to: toNow, cc: ccNow.filter((a) => !toNow.includes(a)) };
    }
    return { kind, bodyHtml: html, attachmentIds: files.filter((f) => f.status === "done" && f.id).map((f) => f.id!), ...(setStatus ? { setStatus } : {}), ...(email ? { email } : {}) };
  }

  /** Nach dem Senden bzw. Planen: Editor leeren, Entwurf verwerfen, „schreibt …“ beenden. */
  function reset() {
    editorRef.current?.clear();
    setHtml("");
    setFiles([]);
    setDraft(ticket.number, null);
    setMailDraft(ticket.number, null);
    setCcOpen(false);
    setExpanded(false);
    setLastDraft(null);
    // Nächste Antwort beginnt wieder mit der Anrede.
    setAppliedGreeting(null);
    reportTyping(false);
  }

  function submit(payload: CreateCommentInput) {
    const email = payload.email;
    addComment.mutate(payload, {
      onSuccess: () => {
        reset();
        onSent?.(payload.kind);
        toast.success(internal ? "Notiz gespeichert" : kind === "CUSTOMER_MESSAGE" ? "Kundennachricht erfasst" : email ? `Antwort gespeichert – E-Mail an ${summarizeRecipients(email.to ?? [])} wird gesendet` : "Antwort im Ticket dokumentiert");
      },
      onError: async (err) => {
        // Kollisionserkennung: Ein Kollege hat inzwischen geantwortet – Verlauf zeigen und nachfragen.
        if (err instanceof ApiError && err.code === "reply_collision") {
          void qc.invalidateQueries({ queryKey: qk.timeline(ticket.number) });
          const ok = await confirm({ title: err.message, description: "Prüfen Sie im Verlauf, ob Ihre Antwort noch passt. Gesendet wird sie zusätzlich zur Antwort Ihres Kollegen.", confirmLabel: "Trotzdem senden" });
          if (ok) submit({ ...payload, confirmCollision: true });
          return;
        }
        setError(err instanceof Error ? err.message : "Die Nachricht konnte nicht gespeichert werden.");
        // Anbindung inzwischen pausiert oder ausgeschaltet: Die Anzeige folgt dem tatsächlichen Zustand.
        if (err instanceof ApiError && err.code === "mail_disabled") void mailInfo.refetch();
      },
    });
  }

  async function send(setStatus?: TicketStatus) {
    const payload = buildPayload(setStatus);
    if (!payload) return;
    // „Senden als Gelöst“ mit Pflicht zur Lösung: erst die Lösung erfassen und speichern, dann senden.
    if (setStatus) {
      const resolution = await resolutionGuard.guard(setStatus);
      if (!resolution) return;
      if (Object.keys(resolution).length > 0) {
        try {
          await apiFetch(`/api/v1/tickets/${ticket.number}`, { method: "PATCH", body: resolution });
          invalidateTicket(qc, ticket.number);
        } catch (err) {
          setError(err instanceof Error ? err.message : "Die Lösung konnte nicht gespeichert werden.");
          return;
        }
      }
    }
    submit(kind === "PUBLIC_REPLY" && draft?.startedAt ? { ...payload, composeStartedAt: draft.startedAt } : payload);
  }

  /** „Senden um …“ (nur öffentliche Antworten): als geplante Antwort speichern; senden wird der Worker. */
  async function schedule(at: Date) {
    const payload = buildPayload();
    if (!payload || kind !== "PUBLIC_REPLY") return;
    setScheduling(true);
    try {
      await apiFetch(`/api/v1/tickets/${ticket.number}/scheduled-replies`, { method: "POST", body: { bodyHtml: payload.bodyHtml, attachmentIds: payload.attachmentIds, email: payload.email, sendAt: at.toISOString() } });
      setScheduleOpen(false);
      reset();
      invalidateTicket(qc, ticket.number);
      toast.success(`Antwort geplant für ${formatSendAt(at)}`);
    } catch (err) {
      setScheduleOpen(false);
      setError(err instanceof Error ? err.message : "Die Antwort konnte nicht geplant werden.");
    } finally {
      setScheduling(false);
    }
  }

  const submitLabel = internal ? "Notiz speichern" : kind === "CUSTOMER_MESSAGE" ? "Nachricht erfassen" : sendMail ? "Antwort senden" : "Antwort dokumentieren";
  const submitTitle = sendMail ? `Im Ticket speichern und per E-Mail an ${summarizeRecipients(to) || "die Empfänger"} senden (Strg+Enter)` : isPublic ? "Im Ticket dokumentieren, ohne E-Mail (Strg+Enter)" : "Strg+Enter";
  const hasSignature = Boolean(signaturePreviewHtml);
  const canEditContact = useCan("customer.write");
  const languageMismatch = info?.language.detected && info.language.detected !== mailLanguage && info.language.contactId ? info.language.detected : null;

  if (collapsed) {
    return (
      <div className="shrink-0 border-t border-line bg-surface px-3 py-2" data-testid="composer-collapsed">
        {closed ? <p className="mb-1.5 text-[12px] text-ink-2">Geschlossen – nur noch interne Notizen.</p> : null}
        <div className="flex items-center gap-2">
          {closed ? null : (
            <button
              type="button"
              onClick={() => (hasDraft ? openAs(kind) : openAs("PUBLIC_REPLY"))}
              data-testid="composer-open"
              className={cn(
                "flex h-11 min-w-0 flex-1 items-center gap-2 rounded-full border px-4 text-left text-[15px]",
                hasDraft ? "border-accent/40 bg-accent-soft text-ink" : "border-line-strong bg-canvas text-ink-3",
              )}
            >
              <MessageSquareReply className="size-4 shrink-0" />
              <span className="truncate">{hasDraft ? (internal ? "Notiz fortsetzen …" : "Entwurf fortsetzen …") : "Antworten …"}</span>
            </button>
          )}
          <button type="button" onClick={() => openAs("INTERNAL_NOTE")} className={cn("flex h-11 shrink-0 items-center gap-1.5 rounded-full border border-note-line bg-note px-4 text-[14px] font-medium text-note-ink", closed && "flex-1 justify-center")}>
            <Lock className="size-4" /> Notiz
          </button>
          {closed ? null : (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="rounded-full" aria-label="Weitere Nachrichtenarten">
                  <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" side="top">
                <DropdownMenuItem onSelect={() => openAs("CUSTOMER_MESSAGE")}>
                  <PhoneIncoming /> Kundennachricht erfassen
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => openAs("FORWARD")}>
                  <Forward /> Weiterleiten
                </DropdownMenuItem>
                {onMacro ? (
                  <DropdownMenuItem onSelect={onMacro}>
                    <Zap /> Makro anwenden
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
    );
  }

  return (
    // Smartphone: höchstens drei Viertel der Höhe – der Rest gehört dem Verlauf; bei wenig Platz scrollt der Editorbereich.
    <div className="shrink-0 border-t border-line bg-surface px-4 pt-2.5 pb-3 max-md:max-h-[75%] max-md:overflow-y-auto max-md:overscroll-contain max-sm:px-3 max-sm:pt-2 max-sm:pb-2">
      {resolutionGuard.dialog}
      {phone && !forwarding ? (
        // Griff: antippen oder nach unten wischen klappt den Editor ein (der Entwurf bleibt erhalten).
        <button
          type="button"
          aria-label="Editor einklappen"
          data-testid="composer-grabber"
          onClick={() => setExpanded(false)}
          onTouchStart={(e) => {
            swipeStart.current = e.touches[0]?.clientY ?? null;
          }}
          onTouchEnd={(e) => {
            const start = swipeStart.current;
            swipeStart.current = null;
            const end = e.changedTouches[0]?.clientY;
            if (start !== null && end !== undefined && end - start > 30) setExpanded(false);
          }}
          className="mx-auto -mt-1 mb-1.5 flex h-5 w-16 touch-none items-center justify-center"
        >
          <span className="h-1 w-10 rounded-full bg-line-strong" aria-hidden />
        </button>
      ) : null}
      {closed ? <p className="mb-2 text-[12px] text-ink-2">Dieses Ticket ist geschlossen. Es können nur noch interne Notizen ergänzt werden.</p> : null}
      <div className="mb-2 flex items-center gap-1">
        {/* Smartphone: eine Zeile, die waagerecht scrollt, mit kurzen Beschriftungen. */}
        <div role="tablist" aria-label="Art der Nachricht" className="flex min-w-0 flex-1 flex-wrap gap-1 max-sm:scroll-x-touch max-sm:flex-nowrap">
          {MODES.map((m) => {
            const active = m.kind === activeKind;
            const disabled = closed && m.kind !== "INTERNAL_NOTE";
            return (
              <button
                key={m.kind}
                type="button"
                role="tab"
                aria-selected={active}
                aria-label={m.label}
                disabled={disabled}
                onClick={() => setKind(m.kind)}
                title={m.kind === "FORWARD" ? (closed ? "Geschlossene Tickets können nicht weitergeleitet werden." : "An Dritte weiterleiten (z. B. Hersteller-Support) – nicht an den Kunden") : undefined}
                className={cn(
                  "flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium transition-colors disabled:opacity-40 pointer-coarse:h-9 pointer-coarse:text-[13px]",
                  active ? (m.kind === "INTERNAL_NOTE" ? "bg-note text-note-ink ring-1 ring-note-line" : "bg-accent-soft text-accent") : "text-ink-2 hover:bg-surface-2",
                )}
              >
                <m.icon className="size-3.5" /> <span className="max-sm:hidden">{m.label}</span>
                <span className="sm:hidden">{m.short}</span>
              </button>
            );
          })}
        </div>
        {!forwarding ? (
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => (phone ? setExpanded(false) : setMinimized(true))}
            aria-label="Editor einklappen"
            title={hasDraft ? "Einklappen – der Entwurf bleibt erhalten" : "Einklappen – mehr Platz für den Verlauf"}
            className="shrink-0"
            data-testid="composer-minimize"
          >
            <ChevronDown />
          </Button>
        ) : null}
      </div>
      {forwarding ? <ForwardComposer ticketNumber={ticket.number} ticketStatus={ticket.status} onDone={() => setKind(draft?.kind ?? "PUBLIC_REPLY")} /> : null}
      <div className={cn("rounded-lg border transition-colors focus-within:ring-2", forwarding && "hidden", internal ? "border-note-line bg-note focus-within:ring-note-line" : "border-line-strong bg-surface focus-within:border-accent focus-within:ring-accent/25")}>
        {/* Versandangaben: nur für öffentliche Antworten und nur mit eingerichteter Anbindung. */}
        {isPublic && info && mailEnabled ? (
          <section aria-label="E-Mail-Versand" className="border-b border-line px-3 py-1.5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
              <label className="flex shrink-0 items-center gap-1.5 font-medium">
                <Checkbox
                  checked={sendMail}
                  onChange={(e) => {
                    updateMail({ send: e.target.checked });
                    if (e.target.checked && to.length === 0) requestAnimationFrame(() => toRef.current?.focus());
                  }}
                />
                Per E-Mail senden
              </label>
              {sendMail ? (
                <span className="ml-auto min-w-0 truncate text-[12px] text-ink-3 max-sm:hidden" title={`Absender der E-Mail: ${info.mailbox}`}>
                  Absender {info.mailbox}
                </span>
              ) : (
                <span className="min-w-0 text-[12px] text-ink-3">
                  {mailDraft?.send === undefined && to.length === 0
                    ? "Kein Empfänger bekannt: Am Ticket ist kein Ansprechpartner mit E-Mail-Adresse hinterlegt. Die Antwort wird nur im Ticket dokumentiert."
                    : "Die Antwort wird nur im Ticket dokumentiert – der Kunde erhält keine E-Mail."}
                </span>
              )}
            </div>
            {sendMail ? (
              <div className="mt-0.5 grid grid-cols-[3.25rem_minmax(0,1fr)] items-start gap-x-2">
                <span className="pt-1.5 text-[12px] text-ink-3">An</span>
                {/* Auf schmalen Bildschirmen rückt „CC hinzufügen“ unter das Feld, damit die Adresse lesbar bleibt. */}
                <div className="flex min-w-0 flex-wrap items-start gap-x-2">
                  <RecipientField ref={toRef} label="An" value={to} onChange={setTo} suggestions={suggestions} exclude={cc} mailbox={info.mailbox} max={info.limits.to} placeholder="E-Mail-Adresse des Empfängers" onSubmit={() => void send()} className="flex-[1_1_16rem]" />
                  {!showCc ? (
                    <button
                      type="button"
                      onClick={() => {
                        setCcOpen(true);
                        requestAnimationFrame(() => ccRef.current?.focus());
                      }}
                      className="my-1.5 shrink-0 rounded text-[12px] font-medium text-accent hover:underline"
                    >
                      CC hinzufügen
                    </button>
                  ) : null}
                </div>
                {showCc ? (
                  <>
                    <span className="pt-1.5 text-[12px] text-ink-3">CC</span>
                    <RecipientField ref={ccRef} label="CC" value={cc} onChange={setCc} suggestions={suggestions} exclude={to} mailbox={info.mailbox} max={info.limits.cc} placeholder="Weitere Empfänger in Kopie" onSubmit={() => void send()} />
                  </>
                ) : null}
                <span className="pt-0.5 text-[12px] text-ink-3">Betreff</span>
                <div className="flex min-w-0 flex-wrap items-center gap-x-3 pt-0.5 text-[12px]">
                  <span className="min-w-0 flex-[1_1_12rem] truncate text-ink-2" title={subjectPreview} data-testid="subject-preview">
                    {subjectPreview}
                  </span>
                  <span
                    className="shrink-0 rounded bg-surface-2 px-1.5 py-px text-[11px] font-medium text-ink-2"
                    data-mail-language={mailLanguage}
                    title={`Sprache der E-Mail (Betreff-Präfix, Signatur, Vorlagen): ${LANGUAGE_LABEL[mailLanguage]} – ${info.language.source === "contact" ? "eingestellt am Ansprechpartner" : info.language.source === "organization" ? "Standardsprache des Kunden" : "Standard"}`}
                  >
                    {LANGUAGE_LABEL[mailLanguage]}
                  </span>
                  {hasSignature ? (
                    <button type="button" onClick={() => setSignatureOpen((o) => !o)} aria-expanded={signatureOpen} className="inline-flex shrink-0 items-center gap-0.5 rounded text-ink-2 hover:text-ink">
                      <ChevronRight className={cn("size-3 transition-transform", signatureOpen && "rotate-90")} /> Signatur wird angehängt
                    </button>
                  ) : (
                    <span className="shrink-0 text-ink-3">ohne Signatur</span>
                  )}
                </div>
                {hasSignature && signatureOpen ? (
                  <div className="col-span-2 mt-1.5 mb-1 rounded-md border border-dashed border-line-strong px-2.5 py-2" role="region" aria-label="Vorschau der Signatur">
                    <p className="mb-1 text-[11px] text-ink-3">Diese Signatur setzt der ServiceDesk beim Senden unter Ihren Text:</p>
                    {/* Vom Server bereinigt (Signatur des Postfachs mit den Angaben des angemeldeten Benutzers). */}
                    <div className="rich-text scroll-thin max-h-32 overflow-y-auto text-[12px] text-ink-2" dangerouslySetInnerHTML={{ __html: signaturePreviewHtml }} />
                  </div>
                ) : null}
                {languageMismatch ? (
                  <p className="col-span-2 mt-1 text-[11px] text-ink-3" data-testid="language-hint">
                    Die letzte Nachricht des Kunden ist vermutlich {languageMismatch === "EN" ? "englisch" : "deutsch"}; die E-Mail geht auf {LANGUAGE_LABEL[mailLanguage]} hinaus.{" "}
                    {canEditContact ? (
                      <button
                        type="button"
                        className="font-medium text-accent hover:underline"
                        onClick={() =>
                          void apiFetch(`/api/v1/contacts/${info.language.contactId}`, { method: "PATCH", body: { language: languageMismatch } })
                            .then(() => {
                              toast.success(`Ansprechpartner auf ${LANGUAGE_LABEL[languageMismatch]} gestellt`);
                              void mailInfo.refetch();
                              void qc.invalidateQueries({ queryKey: ["ticket-copilot"] });
                            })
                            .catch(showError)
                        }
                      >
                        Ansprechpartner auf {LANGUAGE_LABEL[languageMismatch]} stellen
                      </button>
                    ) : null}
                  </p>
                ) : null}
              </div>
            ) : null}
          </section>
        ) : null}
        <RichTextEditor
          key={editorKey}
          ref={editorRef}
          ariaLabel={mode.label}
          initialHtml={html}
          placeholder={mode.placeholder}
          onChange={onChange}
          onSubmit={() => void send()}
          minHeight={84}
          mentionCandidates={internal ? (mentionable.data ?? []) : null}
          toolbarExtra={
            <>
              {isPublic && templates.data?.length ? <TemplateMenu templates={templates.data} language={mailLanguage} onInsert={(templateHtml) => editorRef.current?.insertHtml(templateHtml)} /> : null}
              {/* Copilot nur für öffentliche Antworten – interne Notizen gehen nie an einen KI-Anbieter. */}
              {isPublic && !closed ? (
                <>
                  <CopilotDraftButton ticketNumber={ticket.number} open={copilotOpen} onOpenChange={setCopilotOpen} onDraft={(result) => void applyDraft(result)} />
                  <RewriteMenu ticketNumber={ticket.number} editorRef={editorRef} />
                </>
              ) : null}
              {onMacro && !closed ? (
                <button type="button" onClick={onMacro} title="Makro anwenden (M)" aria-label="Makro anwenden (Editor)" className="ml-1 flex h-7 items-center gap-1 rounded px-1.5 text-[12px] text-ink-2 hover:bg-black/5 hover:text-ink dark:hover:bg-white/10 pointer-coarse:h-10">
                  <Zap className="size-3.5" /> Makro
                </button>
              ) : null}
            </>
          }
          footer={
            <>
              <AttachButton onFiles={upload} />
              <div className="flex">
                <Button variant={internal ? "note" : "primary"} size="sm" disabled={!canSend} onClick={() => void send()} className={cn(!closed && "rounded-r-none")} title={submitTitle}>
                  {addComment.isPending ? "Wird gespeichert …" : submitLabel}
                </Button>
                {!closed ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant={internal ? "note" : "primary"} size="icon-sm" disabled={!canSend} aria-label="Senden und Status setzen" className="rounded-l-none border-l border-white/25">
                        <ChevronDown />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuLabel>Speichern und Status setzen</DropdownMenuLabel>
                      {SUBMIT_AS.map((s) => (
                        <DropdownMenuItem key={s} onSelect={() => void send(s)}>
                          {submitLabel} als „{STATUS_LABEL[s]}“
                        </DropdownMenuItem>
                      ))}
                      {isPublic ? (
                        <>
                          <DropdownMenuSeparator />
                          <DropdownMenuLabel>Später senden</DropdownMenuLabel>
                          {schedulePresets().map((p) => (
                            <DropdownMenuItem key={p.key} disabled={scheduling} onSelect={() => void schedule(p.at)}>
                              <CalendarClock /> {p.label}
                              <span className="ml-auto pl-3 text-[11px] text-ink-3">{formatSendAt(p.at)}</span>
                            </DropdownMenuItem>
                          ))}
                          <DropdownMenuItem disabled={scheduling} onSelect={() => setScheduleOpen(true)}>
                            <CalendarClock /> Zeitpunkt wählen …
                          </DropdownMenuItem>
                        </>
                      ) : null}
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </div>
            </>
          }
        />
        <PendingFileChips files={files} onRemove={removeFile} />
      </div>
      {isPublic && !forwarding && lastDraft ? (
        <DraftInfo
          ticketNumber={ticket.number}
          draft={lastDraft.draft}
          inserted={lastDraft.inserted}
          prepared={lastDraft.prepared}
          onDismiss={() => {
            if (lastDraft.prepared && !lastDraft.inserted) consumePrepared.mutate({ id: lastDraft.draft.id, action: "dismissed" });
            setLastDraft(null);
          }}
          onInsert={() => {
            const editor = editorRef.current;
            editor?.setHtml(editor.isEmpty() || onlyGreeting ? personalize(lastDraft.draft.draftHtml) : `${html}${lastDraft.draft.draftHtml}`);
            if (lastDraft.prepared) consumePrepared.mutate({ id: lastDraft.draft.id, action: "inserted" });
            setLastDraft({ ...lastDraft, inserted: true });
            toast.success("Entwurf eingefügt – bitte prüfen und selbst senden");
          }}
        />
      ) : null}
      {isPublic ? <ScheduleDialog open={scheduleOpen} onOpenChange={setScheduleOpen} onSchedule={(at) => void schedule(at)} pending={scheduling} /> : null}
      {error && !forwarding ? <ErrorNote error={error} className="mt-1.5" /> : null}
      {isPublic && !forwarding ? (
        attachmentsTooLarge ? (
          <p role="alert" className="mt-1.5 text-[12px] text-danger">
            Die Anhänge sind zusammen {formatMegabytes(attachedBytes)} groß; per E-Mail lassen sich höchstens {info?.limits.attachmentsMb} MB senden. Entfernen Sie Anhänge oder schalten Sie „Per E-Mail senden“ aus.
          </p>
        ) : sendMail && files.length > 0 ? (
          <p className="mt-1.5 text-[11px] text-ink-3">
            Die Anhänge werden mit der E-Mail gesendet ({formatBytes(attachedBytes)} von höchstens {info?.limits.attachmentsMb} MB).
          </p>
        ) : mailInfo.error ? (
          <p className="mt-1.5 text-[11px] text-ink-3">
            Die Angaben zum E-Mail-Versand konnten nicht geladen werden ({mailInfo.error.message}). Die Antwort wird nur im Ticket dokumentiert.{" "}
            <button type="button" className="font-medium text-accent hover:underline" onClick={() => void mailInfo.refetch()}>
              Erneut laden
            </button>
          </p>
        ) : info && !mailEnabled ? (
          <p className="mt-1.5 text-[11px] text-ink-3">
            {info.mailbox
              ? "Die E-Mail-Anbindung ist pausiert. Die Antwort wird im Ticket dokumentiert, aber nicht an den Kunden gesendet."
              : "Die E-Mail-Anbindung ist nicht eingerichtet. Die Antwort wird im Ticket dokumentiert, aber nicht an den Kunden gesendet."}
          </p>
        ) : null
      ) : null}
    </div>
  );
});
