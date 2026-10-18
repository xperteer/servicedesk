"use client";

import { ChevronRight, Forward, Paperclip, Quote } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { RichTextEditor, type RichTextEditorHandle } from "@/components/common/editor";
import { RecipientField, type RecipientFieldHandle } from "@/components/mail/recipient-field";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/input";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import type { TicketStatus } from "@/generated/prisma/enums";
import { ApiError } from "@/lib/client/api";
import { useForwardTicket, useTicketForward, type TicketForwardDto } from "@/lib/client/mail";
import { formatBytes, formatDateTime } from "@/lib/format";
import { STATUS_LABEL } from "@/lib/labels";
import { formatMegabytes, summarizeRecipients, validateRecipients } from "@/lib/mail-ui";
import { cn } from "@/lib/utils";

/**
 * Weiterleitung an Dritte (z. B. Hersteller-Support): Empfänger frei oder aus den gespeicherten Weiterleitungszielen,
 * eigener Text, zitierte Nachrichten und Anhänge des Tickets. Gesendet wird erst mit „Weiterleitung senden“; im Ticket
 * entsteht eine interne Nachricht „Weitergeleitet an …“. Der Kunde ist als Empfänger ausgeschlossen.
 */

const WAITING: TicketStatus = "WAITING_THIRD_PARTY";

/** Gehört die Adresse zum Kunden des Tickets (Ansprechpartner oder E-Mail-Domain)? Der Server prüft dasselbe. */
function customerAddress(address: string, customer: TicketForwardDto["customer"]): boolean {
  return customer.addresses.includes(address) || customer.domains.includes(address.slice(address.lastIndexOf("@") + 1));
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <span className="pt-1.5 text-[12px] text-ink-3">{label}</span>
      <div className="min-w-0">{children}</div>
    </>
  );
}

function Disclosure({ open, onToggle, label, summary, icon: Icon }: { open: boolean; onToggle: () => void; label: string; summary: string; icon: React.ComponentType<{ className?: string }> }) {
  return (
    <button type="button" onClick={onToggle} aria-expanded={open} aria-label={label} className="inline-flex min-w-0 max-w-full items-center gap-1 rounded py-1 text-left text-[12px] text-ink-2 hover:text-ink">
      <ChevronRight className={cn("size-3 shrink-0 transition-transform", open && "rotate-90")} />
      <Icon className="size-3.5 shrink-0 text-ink-3" />
      <span className="truncate">{summary}</span>
    </button>
  );
}

export function ForwardComposer({ ticketNumber, ticketStatus, onDone }: { ticketNumber: number; ticketStatus: TicketStatus; onDone: () => void }) {
  const query = useTicketForward(ticketNumber);
  const info = query.data;
  if (query.isLoading) return <Skeleton className="h-28" />;
  if (query.error || !info) {
    return (
      <div className="rounded-lg border border-line-strong px-3 py-2.5">
        <ErrorNote error={query.error ?? "Die Angaben zur Weiterleitung konnten nicht geladen werden."} />
      </div>
    );
  }
  if (!info.enabled) {
    return (
      <p className="rounded-lg border border-line-strong px-3 py-2.5 text-[12px] text-ink-2" role="status">
        {info.mailbox
          ? "Die E-Mail-Anbindung ist pausiert. Solange sie nicht wieder eingeschaltet ist, kann nicht weitergeleitet werden."
          : "Weiterleiten ist nur mit eingerichteter E-Mail-Anbindung möglich (Verwaltung → E-Mail)."}
      </p>
    );
  }
  return <ForwardForm key={ticketNumber} info={info} ticketNumber={ticketNumber} ticketStatus={ticketStatus} onDone={onDone} onRefresh={() => void query.refetch()} />;
}

function ForwardForm({ info, ticketNumber, ticketStatus, onDone, onRefresh }: { info: TicketForwardDto; ticketNumber: number; ticketStatus: TicketStatus; onDone: () => void; onRefresh: () => void }) {
  const [to, setTo] = React.useState<string[]>([]);
  const [cc, setCc] = React.useState<string[]>([]);
  const [ccOpen, setCcOpen] = React.useState(false);
  const [html, setHtml] = React.useState("");
  const [quoteIds, setQuoteIds] = React.useState<string[]>(info.defaultQuoteIds);
  const [attachmentIds, setAttachmentIds] = React.useState<string[]>([]);
  const [quotesOpen, setQuotesOpen] = React.useState(false);
  const [attachmentsOpen, setAttachmentsOpen] = React.useState(false);
  const [signatureOpen, setSignatureOpen] = React.useState(false);
  const [setWaiting, setSetWaiting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const editorRef = React.useRef<RichTextEditorHandle>(null);
  const toRef = React.useRef<RecipientFieldHandle>(null);
  const ccRef = React.useRef<RecipientFieldHandle>(null);
  const forward = useForwardTicket(ticketNumber);

  const showCc = ccOpen || cc.length > 0;
  const selectedBytes = info.attachments.filter((a) => attachmentIds.includes(a.id)).reduce((sum, a) => sum + a.sizeBytes, 0);
  const limitBytes = info.limits.attachmentsMb * 1024 * 1024;
  const tooLarge = selectedBytes > limitBytes;
  const canSend = !tooLarge && !forward.isPending;
  const alreadyWaiting = ticketStatus === WAITING;
  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const addTarget = (address: string) => {
    setError(null);
    if (to.includes(address) || cc.includes(address)) return;
    if (to.length >= info.limits.to) return setError(`Höchstens ${info.limits.to} Empfänger im Feld „An“.`);
    setTo([...to, address]);
  };

  const quoteSummary =
    quoteIds.length === 0
      ? "Keine Nachricht zitiert"
      : quoteIds.length === 1
        ? (() => {
            const q = info.quotable.find((x) => x.id === quoteIds[0]);
            return q ? `Zitiert: ${q.fromCustomer ? "Nachricht" : "Antwort"} von ${q.authorName} (${formatDateTime(q.createdAt)})` : "1 Nachricht zitiert";
          })()
        : `${quoteIds.length} Nachrichten zitiert`;
  const attachmentSummary =
    info.attachments.length === 0
      ? "Das Ticket hat keine Anhänge"
      : attachmentIds.length === 0
        ? `Keine Anhänge (${info.attachments.length} verfügbar)`
        : `${attachmentIds.length} von ${info.attachments.length} Anhängen · ${formatBytes(selectedBytes)} von höchstens ${info.limits.attachmentsMb} MB`;

  function send() {
    if (!canSend) return;
    setError(null);
    const toNow = toRef.current ? toRef.current.commitPending() : to;
    const ccNow = ccRef.current ? ccRef.current.commitPending() : cc;
    if (!toNow || !ccNow) return;
    const problem = validateRecipients({ to: toNow, cc: ccNow }, { mailbox: info.mailbox, limits: info.limits });
    if (problem) {
      setError(problem.replace("Für den Versand per E-Mail fehlt ein Empfänger", "Für die Weiterleitung fehlt ein Empfänger"));
      toRef.current?.focus();
      return;
    }
    const customer = [...toNow, ...ccNow].find((a) => customerAddress(a, info.customer));
    if (customer) {
      setError(`„${customer}“ gehört zum Kunden dieses Tickets. Weiterleitungen gehen nur an Dritte – für den Kunden verwenden Sie „Öffentliche Antwort“.`);
      return;
    }
    if (tooLarge) return;
    forward.mutate(
      { to: toNow, cc: ccNow.filter((a) => !toNow.includes(a)), bodyHtml: html, quoteCommentIds: quoteIds, attachmentIds, setWaitingThirdParty: setWaiting && !alreadyWaiting },
      {
        onSuccess: () => {
          const names = toNow.map((a) => info.targets.find((t) => t.address === a)?.name ?? a);
          toast.success(`Weitergeleitet – E-Mail an ${summarizeRecipients(names)} wird gesendet`);
          editorRef.current?.clear();
          onDone();
        },
        onError: (err) => {
          setError(err instanceof Error ? err.message : "Die Weiterleitung konnte nicht gespeichert werden.");
          // Anbindung inzwischen pausiert oder ausgeschaltet: Die Anzeige folgt dem tatsächlichen Zustand.
          if (err instanceof ApiError && err.code === "mail_disabled") onRefresh();
        },
      },
    );
  }

  return (
    <>
      <div className="rounded-lg border border-line-strong bg-surface transition-colors focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25">
        <section aria-label="Weiterleitung" className="scroll-thin max-h-[45vh] overflow-y-auto border-b border-line px-3 py-1.5">
          <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-ink-3">
            <span className="inline-flex items-center gap-1 font-medium text-ink-2">
              <Forward className="size-3.5" /> Weiterleitung an Dritte
            </span>
            <span>Geht nicht an den Kunden · steht im Ticket als interne Nachricht</span>
            <span className="ml-auto min-w-0 truncate" title={`Absender der E-Mail: ${info.mailbox}`}>
              Absender {info.mailbox}
            </span>
          </p>
          <div className="mt-1 grid grid-cols-[3.75rem_minmax(0,1fr)] items-start gap-x-2">
            {info.targets.length > 0 ? (
              <Row label="Ziel">
                <div className="flex flex-wrap gap-1 py-1" role="group" aria-label="Gespeicherte Weiterleitungsziele">
                  {info.targets.map((t) => {
                    const chosen = to.includes(t.address) || cc.includes(t.address);
                    return (
                      <button
                        key={t.id}
                        type="button"
                        aria-pressed={chosen}
                        onClick={() => (chosen ? (setTo(to.filter((a) => a !== t.address)), setCc(cc.filter((a) => a !== t.address))) : addTarget(t.address))}
                        title={t.description ? `${t.address} – ${t.description}` : t.address}
                        className={cn("h-6 rounded-full border px-2.5 text-[12px] font-medium transition-colors", chosen ? "border-accent bg-accent-soft text-accent" : "border-line-strong text-ink-2 hover:bg-surface-2")}
                      >
                        {t.name}
                      </button>
                    );
                  })}
                </div>
              </Row>
            ) : null}
            <Row label="An">
              <div className="flex min-w-0 flex-wrap items-start gap-x-2">
                <RecipientField ref={toRef} label="An" value={to} onChange={(next) => (setError(null), setTo(next))} suggestions={info.suggestions} exclude={cc} mailbox={info.mailbox} max={info.limits.to} placeholder="E-Mail-Adresse des Empfängers (z. B. Hersteller-Support)" onSubmit={send} className="flex-[1_1_16rem]" />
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
            </Row>
            {showCc ? (
              <Row label="CC">
                <RecipientField ref={ccRef} label="CC" value={cc} onChange={(next) => (setError(null), setCc(next))} suggestions={info.suggestions} exclude={to} mailbox={info.mailbox} max={info.limits.cc} placeholder="Weitere Empfänger in Kopie" onSubmit={send} />
              </Row>
            ) : null}
            <span className="pt-1 text-[12px] text-ink-3">Betreff</span>
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 pt-1 text-[12px]">
              <span className="min-w-0 flex-[1_1_12rem] truncate text-ink-2" title={info.subjectPreview} data-testid="forward-subject">
                {info.subjectPreview}
              </span>
              {info.signaturePreviewHtml ? (
                <button type="button" onClick={() => setSignatureOpen((o) => !o)} aria-expanded={signatureOpen} className="inline-flex shrink-0 items-center gap-0.5 rounded text-ink-2 hover:text-ink">
                  <ChevronRight className={cn("size-3 transition-transform", signatureOpen && "rotate-90")} /> Signatur wird angehängt
                </button>
              ) : (
                <span className="shrink-0 text-ink-3">ohne Signatur</span>
              )}
            </div>
            {info.signaturePreviewHtml && signatureOpen ? (
              <div className="col-span-2 mt-1.5 mb-1 rounded-md border border-dashed border-line-strong px-2.5 py-2" role="region" aria-label="Vorschau der Signatur">
                {/* Vom Server bereinigt (Signatur des Postfachs mit den Angaben des angemeldeten Benutzers). */}
                <div className="rich-text scroll-thin max-h-32 overflow-y-auto text-[12px] text-ink-2" dangerouslySetInnerHTML={{ __html: info.signaturePreviewHtml }} />
              </div>
            ) : null}
            <span className="pt-1 text-[12px] text-ink-3">Zitat</span>
            <div className="min-w-0">
              <Disclosure open={quotesOpen} onToggle={() => setQuotesOpen((o) => !o)} label="Zitierte Nachrichten wählen" summary={quoteSummary} icon={Quote} />
              {quotesOpen ? (
                info.quotable.length === 0 ? (
                  <p className="pb-1 text-[12px] text-ink-3">Das Ticket enthält keine Nachricht, die sich zitieren lässt.</p>
                ) : (
                  <ul className="mb-1 space-y-0.5" aria-label="Zitierbare Nachrichten">
                    {info.quotable.map((q) => (
                      <li key={q.id}>
                        <label className="flex cursor-pointer items-start gap-2 rounded px-1 py-1 text-[12px] hover:bg-surface-2">
                          <Checkbox className="mt-0.5" checked={quoteIds.includes(q.id)} onChange={() => setQuoteIds(toggle(quoteIds, q.id))} aria-label={`${q.fromCustomer ? "Nachricht" : "Antwort"} von ${q.authorName} vom ${formatDateTime(q.createdAt)} zitieren`} />
                          <span className="min-w-0">
                            <span className="font-medium">{q.authorName}</span>
                            <span className="text-ink-3"> · {q.fromCustomer ? "Kunde" : "Antwort"} · {formatDateTime(q.createdAt)}</span>
                            <span className="block truncate text-ink-2">{q.preview || "(ohne Text)"}</span>
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                )
              ) : null}
            </div>
            <span className="pt-1 text-[12px] text-ink-3">Anhänge</span>
            <div className="min-w-0">
              <Disclosure open={attachmentsOpen} onToggle={() => setAttachmentsOpen((o) => !o)} label="Anhänge wählen" summary={attachmentSummary} icon={Paperclip} />
              {attachmentsOpen && info.attachments.length > 0 ? (
                <ul className="mb-1 space-y-0.5" aria-label="Anhänge des Tickets">
                  {info.attachments.map((a) => (
                    <li key={a.id}>
                      <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-[12px] hover:bg-surface-2">
                        <Checkbox checked={attachmentIds.includes(a.id)} onChange={() => setAttachmentIds(toggle(attachmentIds, a.id))} aria-label={`${a.fileName} mitsenden`} />
                        <span className="min-w-0 flex-1 truncate">{a.fileName}</span>
                        <span className="shrink-0 text-ink-3">
                          {a.internal ? "intern · " : a.fromCustomer ? "vom Kunden · " : ""}
                          {formatBytes(a.sizeBytes)}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          </div>
        </section>
        <RichTextEditor
          ref={editorRef}
          ariaLabel="Weiterleiten"
          placeholder="Eigener Text an den Empfänger (optional) – z. B. was zu prüfen ist …"
          onChange={(next) => {
            setHtml(next);
            setError(null);
          }}
          onSubmit={send}
          minHeight={72}
          footer={
            <>
              <label className={cn("flex items-center gap-1.5 text-[12px] text-ink-2", alreadyWaiting && "opacity-60")} title={alreadyWaiting ? `Das Ticket steht bereits auf „${STATUS_LABEL[WAITING]}“.` : "Die Lösungsfrist ruht, bis der Empfänger antwortet; dann wird das Ticket wieder „Offen“."}>
                <Checkbox checked={alreadyWaiting || setWaiting} disabled={alreadyWaiting} onChange={(e) => setSetWaiting(e.target.checked)} />
                Status auf „{STATUS_LABEL[WAITING]}“ setzen
              </label>
              <Button variant="primary" size="sm" disabled={!canSend} onClick={send} title={to.length ? `Im Ticket als interne Nachricht festhalten und per E-Mail an ${summarizeRecipients(to)} senden (Strg+Enter)` : "Empfänger angeben, dann senden (Strg+Enter)"}>
                <Forward /> {forward.isPending ? "Wird gesendet …" : "Weiterleitung senden"}
              </Button>
            </>
          }
        />
      </div>
      {error ? <ErrorNote error={error} className="mt-1.5" /> : null}
      {tooLarge ? (
        <p role="alert" className="mt-1.5 text-[12px] text-danger">
          Die gewählten Anhänge sind zusammen {formatMegabytes(selectedBytes)} groß; per E-Mail lassen sich höchstens {info.limits.attachmentsMb} MB senden. Wählen Sie weniger Anhänge.
        </p>
      ) : null}
    </>
  );
}
