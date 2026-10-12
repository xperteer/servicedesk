"use client";

import { ChevronDown, Lock, MessageSquareReply, PhoneIncoming } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { RichTextEditor, type RichTextEditorHandle } from "@/components/common/editor";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/input";
import { Avatar, Skeleton } from "@/components/ui/misc";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/overlays";
import type { TicketStatus } from "@/generated/prisma/enums";
import { apiFetch } from "@/lib/client/api";
import { useAddComment, type TicketDto, type TimelineDto } from "@/lib/client/queries";
import { useWorkspace } from "@/lib/client/store";
import { formatDateTime, formatMinutes, formatRelative } from "@/lib/format";
import { AUDIT_FIELD_LABEL, LINK_LABEL, PRIORITY_LABEL, STATUS_LABEL, CHANNEL_LABEL } from "@/lib/labels";
import { cn } from "@/lib/utils";
import type { CommentKind } from "@/modules/tickets/schemas";
import { AttachButton, AttachmentList, PendingFileChips, type PendingFile } from "./attachments";

type CommentDto = TimelineDto["comments"][number];
type EventDto = TimelineDto["events"][number];

// ───────────────────────────── Verlauf ─────────────────────────────

function Message({ comment }: { comment: CommentDto }) {
  if (comment.authorType === "SYSTEM") {
    return (
      <li className="flex items-center gap-3 py-1 text-[12px] text-ink-3">
        <span className="h-px flex-1 bg-line" />
        <span dangerouslySetInnerHTML={{ __html: comment.bodyHtml.replace(/<\/?p>/g, "") }} />
        <span className="shrink-0">{formatRelative(comment.createdAt)}</span>
        <span className="h-px flex-1 bg-line" />
      </li>
    );
  }
  const internal = comment.visibility === "INTERNAL";
  const fromCustomer = comment.authorType === "CONTACT";
  return (
    <li className="flex gap-3" data-visibility={comment.visibility}>
      <Avatar name={comment.authorName} size={30} className="mt-0.5" />
      <article className={cn("min-w-0 flex-1 rounded-lg border px-3.5 py-2.5", internal ? "border-note-line bg-note" : "border-line bg-surface")} aria-label={`${internal ? "Interne Notiz" : fromCustomer ? "Nachricht vom Kunden" : "Öffentliche Antwort"} von ${comment.authorName}`}>
        <header className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="font-semibold">{comment.authorName}</span>
          {internal ? (
            <span className="inline-flex items-center gap-1 text-[12px] font-medium text-note-ink">
              <Lock className="size-3" /> Interne Notiz
            </span>
          ) : fromCustomer ? (
            <span className="text-[12px] text-ink-3">Kunde</span>
          ) : (
            <span className="text-[12px] text-ink-3">Öffentliche Antwort</span>
          )}
          <time className="ml-auto text-[12px] text-ink-3" dateTime={comment.createdAt} title={formatDateTime(comment.createdAt)}>
            {formatRelative(comment.createdAt)}
          </time>
        </header>
        {/* Das HTML wurde beim Speichern serverseitig bereinigt (sanitizeRichText). */}
        <div className="rich-text" dangerouslySetInnerHTML={{ __html: comment.bodyHtml }} />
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
    case "ticket.update":
      return Object.entries(e.changes ?? {}).map(([field, c]) => `${AUDIT_FIELD_LABEL[field] ?? field}: ${describeValue(field, c.from)} → ${describeValue(field, c.to)}`);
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
    case "time_entry.create":
      return [`hat ${formatMinutes(Number(m.durationMinutes))} gebucht (${String(m.serviceType)})`];
    case "time_entry.approve":
      return [`hat eine Zeitbuchung über ${formatMinutes(Number(m.durationMinutes))} freigegeben`];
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
      <span className="min-w-0 flex-1">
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

export function Timeline({ timeline, loading }: { timeline: TimelineDto | undefined; loading: boolean }) {
  const [showEvents, setShowEvents] = React.useState(false);
  const endRef = React.useRef<HTMLDivElement>(null);
  const count = timeline?.comments.length ?? 0;
  React.useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [count, showEvents]);

  const entries = React.useMemo(() => {
    if (!timeline) return [];
    const all: ({ kind: "comment"; at: string; comment: CommentDto } | { kind: "event"; at: string; event: EventDto })[] = timeline.comments.map((comment) => ({ kind: "comment", at: comment.createdAt, comment }));
    if (showEvents) all.push(...timeline.events.map((event) => ({ kind: "event" as const, at: event.at, event })));
    return all.sort((a, b) => a.at.localeCompare(b.at));
  }, [timeline, showEvents]);

  return (
    <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-4 py-4" aria-label="Verlauf">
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
          <ol className="space-y-3.5">{entries.map((entry) => (entry.kind === "comment" ? <Message key={entry.comment.id} comment={entry.comment} /> : <EventLine key={entry.event.id} event={entry.event} />))}</ol>
        </>
      )}
      <div ref={endRef} />
    </div>
  );
}

// ───────────────────────────── Antwortbereich ─────────────────────────────

const MODES: { kind: CommentKind; label: string; icon: React.ComponentType<{ className?: string }>; placeholder: string }[] = [
  { kind: "PUBLIC_REPLY", label: "Öffentliche Antwort", icon: MessageSquareReply, placeholder: "Antwort an den Kunden schreiben …" },
  { kind: "INTERNAL_NOTE", label: "Interne Notiz", icon: Lock, placeholder: "Interne Notiz – für den Kunden nie sichtbar …" },
  { kind: "CUSTOMER_MESSAGE", label: "Kundennachricht", icon: PhoneIncoming, placeholder: "Rückmeldung des Kunden festhalten (Telefonat, weitergeleitete E-Mail) …" },
];

const SUBMIT_AS: TicketStatus[] = ["OPEN", "PENDING", "ON_HOLD", "SOLVED"];

export type ComposerHandle = { focus: (kind: CommentKind) => void };

/**
 * Integrierter Editor für Antworten und Notizen. Der Modus bestimmt die Sichtbarkeit;
 * interne Notizen sind farblich klar abgesetzt, damit nichts versehentlich an den Kunden geht.
 */
export const Composer = React.forwardRef<ComposerHandle, { ticket: TicketDto }>(function Composer({ ticket }, ref) {
  const closed = ticket.status === "CLOSED";
  const draft = useWorkspace((s) => s.drafts[ticket.number]);
  const setDraft = useWorkspace((s) => s.setDraft);
  const [kindState, setKindState] = React.useState<CommentKind>(draft?.kind ?? "PUBLIC_REPLY");
  // An geschlossenen Tickets sind nur interne Notizen möglich – unabhängig vom zuletzt gewählten Modus.
  const kind: CommentKind = closed ? "INTERNAL_NOTE" : kindState;
  const [html, setHtml] = React.useState(draft?.html ?? "");
  const [files, setFiles] = React.useState<PendingFile[]>([]);
  const editorRef = React.useRef<RichTextEditorHandle>(null);
  const addComment = useAddComment(ticket.number);
  const mode = MODES.find((m) => m.kind === kind)!;
  const internal = kind === "INTERNAL_NOTE";

  const setKind = (next: CommentKind) => {
    setKindState(next);
    if (html) setDraft(ticket.number, { kind: next, html });
  };
  const onChange = (next: string) => {
    setHtml(next);
    setDraft(ticket.number, next ? { kind, html: next } : null);
  };

  React.useImperativeHandle(ref, () => ({
    focus: (next) => {
      // setKind (nicht nur der lokale Zustand): Der Modus wird mit dem Entwurf gespeichert, damit eine
      // als interne Notiz begonnene Nachricht nach einem Tabwechsel nicht als öffentliche Antwort zurückkehrt.
      if (!closed || next === "INTERNAL_NOTE") setKind(next);
      requestAnimationFrame(() => editorRef.current?.focus());
    },
  }));

  async function upload(added: File[]) {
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
    setFiles((prev) => prev.filter((f) => f.key !== file.key));
    if (file.id) void apiFetch(`/api/v1/attachments/${file.id}`, { method: "DELETE" }).catch(() => undefined);
  }

  const uploading = files.some((f) => f.status === "uploading");
  const canSend = html.trim().length > 0 && !uploading && !addComment.isPending;

  function send(setStatus?: TicketStatus) {
    if (!canSend) return;
    addComment.mutate(
      { kind, bodyHtml: html, attachmentIds: files.filter((f) => f.status === "done" && f.id).map((f) => f.id!), ...(setStatus ? { setStatus } : {}) },
      {
        onSuccess: () => {
          editorRef.current?.clear();
          setHtml("");
          setFiles([]);
          setDraft(ticket.number, null);
          toast.success(internal ? "Notiz gespeichert" : kind === "CUSTOMER_MESSAGE" ? "Kundennachricht erfasst" : "Antwort gespeichert");
        },
      },
    );
  }

  const submitLabel = internal ? "Notiz speichern" : kind === "CUSTOMER_MESSAGE" ? "Nachricht erfassen" : "Antwort senden";

  return (
    <div className="shrink-0 border-t border-line bg-surface px-4 pt-2.5 pb-3">
      {closed ? <p className="mb-2 text-[12px] text-ink-2">Dieses Ticket ist geschlossen. Es können nur noch interne Notizen ergänzt werden.</p> : null}
      <div role="tablist" aria-label="Art der Nachricht" className="mb-2 flex flex-wrap gap-1">
        {MODES.map((m) => {
          const active = m.kind === kind;
          const disabled = closed && m.kind !== "INTERNAL_NOTE";
          return (
            <button
              key={m.kind}
              type="button"
              role="tab"
              aria-selected={active}
              disabled={disabled}
              onClick={() => setKind(m.kind)}
              className={cn(
                "flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium transition-colors disabled:opacity-40",
                active ? (m.kind === "INTERNAL_NOTE" ? "bg-note text-note-ink ring-1 ring-note-line" : "bg-accent-soft text-accent") : "text-ink-2 hover:bg-surface-2",
              )}
            >
              <m.icon className="size-3.5" /> {m.label}
            </button>
          );
        })}
      </div>
      <div className={cn("rounded-lg border transition-colors focus-within:ring-2", internal ? "border-note-line bg-note focus-within:ring-note-line" : "border-line-strong bg-surface focus-within:border-accent focus-within:ring-accent/25")}>
        <RichTextEditor
          ref={editorRef}
          ariaLabel={mode.label}
          initialHtml={draft?.html ?? ""}
          placeholder={mode.placeholder}
          onChange={onChange}
          onSubmit={() => send()}
          minHeight={84}
          footer={
            <>
              <AttachButton onFiles={upload} />
              <div className="flex">
                <Button variant={internal ? "note" : "primary"} size="sm" disabled={!canSend} onClick={() => send()} className={cn(!closed && "rounded-r-none")} title="Strg+Enter">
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
                        <DropdownMenuItem key={s} onSelect={() => send(s)}>
                          {submitLabel} als „{STATUS_LABEL[s]}“
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </div>
            </>
          }
        />
        <PendingFileChips files={files} onRemove={removeFile} />
      </div>
      {kind === "PUBLIC_REPLY" ? (
        <p className="mt-1.5 text-[11px] text-ink-3">Der E-Mail-Versand ist noch nicht angebunden (Phase 2). Die Antwort wird im Ticket dokumentiert, aber nicht an den Kunden gesendet.</p>
      ) : null}
    </div>
  );
});
