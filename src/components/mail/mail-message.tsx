"use client";

import { ChevronRight, Forward, Paperclip, RefreshCw } from "lucide-react";
import * as React from "react";
import { RichHtml } from "@/components/common/rich-html";
import { AttachmentList } from "@/components/tickets/attachments";
import { Button } from "@/components/ui/button";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import { Dialog, DialogContent } from "@/components/ui/overlays";
import { toast } from "sonner";
import { useMailMessage, useRefreshMail, type MailMessageDto } from "@/lib/client/mail";
import { formatDateTime } from "@/lib/format";
import { MAIL_STATUS_LABEL } from "@/lib/labels";
import { formatAddress, type MailAddressDto } from "@/lib/mail-ui";
import { cn } from "@/lib/utils";

/** Reihenfolge und Schreibweise der angezeigten Kopfzeilen; unbekannte folgen alphabetisch. */
const HEADER_ORDER = ["message-id", "in-reply-to", "references", "return-path", "reply-to", "auto-submitted", "x-auto-response-suppress", "precedence", "list-id", "list-unsubscribe", "content-type"];

function AddressList({ list }: { list: MailAddressDto[] }) {
  if (list.length === 0) return <span className="text-ink-3">–</span>;
  return <>{list.map(formatAddress).join(", ")}</>;
}

/** Absender, Empfänger und Zeitpunkt einer E-Mail. Alle Angaben sind reiner Text – sie stammen vom Absender. */
export function MailEnvelope({ message, className }: { message: MailMessageDto; className?: string }) {
  const inbound = message.direction === "INBOUND";
  const at = inbound ? message.receivedAt : message.sentAt;
  return (
    <dl className={cn("grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-[12px] [&_dd]:wrap-anywhere [&_dt]:text-ink-3", className)}>
      <dt>Von</dt>
      <dd>{formatAddress(message.from)}</dd>
      <dt>An</dt>
      <dd>
        <AddressList list={message.to} />
      </dd>
      {message.cc.length > 0 ? (
        <>
          <dt>CC</dt>
          <dd>
            <AddressList list={message.cc} />
          </dd>
        </>
      ) : null}
      {message.replyTo && message.replyTo !== message.from.address ? (
        <>
          <dt>Antwort an</dt>
          <dd>{message.replyTo}</dd>
        </>
      ) : null}
      <dt>{inbound ? "Eingang" : "Gesendet"}</dt>
      <dd className="tnum">{at ? formatDateTime(at) : inbound ? "–" : `noch nicht (${MAIL_STATUS_LABEL[message.status]})`}</dd>
    </dl>
  );
}

/**
 * Inhalt einer E-Mail. Das HTML wurde vom Server bereinigt (nur Textformatierung, keine entfernten Inhalte,
 * keine Skripte) und wird genauso dargestellt wie jede andere Nachricht des Verlaufs.
 */
export function MailBody({ html, className }: { html: string; className?: string }) {
  if (!html.trim()) return <p className={cn("text-ink-3", className)}>Diese E-Mail hat keinen Text.</p>;
  return (
    <div className={cn("scroll-thin overflow-x-auto", className)}>
      <RichHtml html={html} />
    </div>
  );
}

function MailHeaders({ headers, internetMessageId }: { headers: Record<string, string>; internetMessageId: string | null }) {
  const [open, setOpen] = React.useState(false);
  const entries = Object.entries(headers);
  if (internetMessageId && !entries.some(([name]) => name === "message-id")) entries.unshift(["message-id", internetMessageId]);
  if (entries.length === 0) return null;
  const rank = (name: string) => {
    const index = HEADER_ORDER.indexOf(name);
    return index === -1 ? HEADER_ORDER.length : index;
  };
  entries.sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));
  return (
    <div>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex items-center gap-1 rounded text-[12px] font-medium text-ink-2 hover:text-ink">
        <ChevronRight className={cn("size-3.5 transition-transform", open && "rotate-90")} /> Kopfzeilen
      </button>
      {open ? (
        <dl className="mt-1.5 space-y-1 rounded-md border border-line bg-surface-2 px-2.5 py-2 font-mono text-[11px]">
          {entries.map(([name, value]) => (
            <div key={name} className="grid gap-x-2 sm:grid-cols-[11rem_minmax(0,1fr)]">
              <dt className="text-ink-3">{name}</dt>
              <dd className="wrap-anywhere">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}

/**
 * Von einem Mitarbeiter an das Postfach weitergeleitete E-Mail: erkannter ursprünglicher Absender. Bei bestätigtem
 * Absender gilt die Zuordnung ihm; sonst nur ein Hinweis mit dem Grund (die Angaben stammen aus dem Text der E-Mail).
 */
export function ForwardOriginNote({ origin }: { origin: NonNullable<MailMessageDto["forwardOrigin"]> }) {
  const original = origin.from ? formatAddress(origin.from) : origin.fromText || "unbekannt";
  return (
    <div data-testid="forward-origin" className={cn("rounded-md border px-3 py-2 text-[12px] wrap-anywhere", origin.assignable ? "border-accent/30 bg-accent-soft text-ink" : "border-warn/40 bg-warn-soft text-ink")}>
      <p className="flex items-start gap-1.5">
        <Forward className="mt-0.5 size-3.5 shrink-0 text-ink-3" aria-hidden />
        <span>
          Von <span className="font-medium">{origin.staffName}</span> weitergeleitet. Ursprünglicher Absender: <span className="font-medium">{original}</span>
          {origin.sentAt ? <>, gesendet {origin.sentAt}</> : null}.
        </span>
      </p>
      <p className="mt-0.5 pl-5 text-ink-2">
        {origin.assignable
          ? "Zugeordnet wird dem ursprünglichen Absender: Seine Nachricht wird Kundennachricht, der Text des Mitarbeiters eine interne Notiz."
          : `Der ursprüngliche Absender wird nicht übernommen – ${origin.verified ? "seine Adresse ist ungültig oder gehört nicht zu einem Kunden." : `${origin.verification}.`} Die E-Mail wird wie jede andere zugeordnet.`}
      </p>
    </div>
  );
}

/** Vollständige Ansicht einer E-Mail: Umschlag, Anhänge, Inhalt und ausgewählte Kopfzeilen. */
export function MailMessageView({ message, showSubject = true }: { message: MailMessageDto; showSubject?: boolean }) {
  return (
    <div className="space-y-3">
      {showSubject ? <h3 className="text-[14px] font-semibold wrap-anywhere">{message.subject || "(Kein Betreff)"}</h3> : null}
      {message.forwardOrigin ? <ForwardOriginNote origin={message.forwardOrigin} /> : null}
      <MailEnvelope message={message} />
      {message.attachments.length > 0 ? (
        <AttachmentList attachments={message.attachments} />
      ) : message.hasAttachments && !message.ticket ? (
        <p className="flex items-start gap-1.5 text-[12px] text-ink-2">
          <Paperclip className="mt-0.5 size-3.5 shrink-0 text-ink-3" /> Diese E-Mail hat Anhänge. Sie liegen noch im Postfach und werden bei der Zuordnung übernommen.
        </p>
      ) : null}
      <MailBody html={message.bodyHtml} className="rounded-md border border-line bg-surface px-3.5 py-3" />
      <MailHeaders headers={message.headers} internetMessageId={message.internetMessageId} />
    </div>
  );
}

/** Ältere E-Mails mit dem heutigen Stand der Darstellung neu einlesen – z. B. damit farbiger Text des Kunden erscheint. */
function RefreshFromMailbox({ messageId, ticketNumber }: { messageId: string; ticketNumber: number }) {
  const refresh = useRefreshMail(ticketNumber);
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line pt-3 text-[12px] text-ink-3">
      <Button
        size="sm"
        disabled={refresh.isPending}
        data-testid="mail-refresh"
        onClick={() =>
          refresh.mutate(messageId, {
            onSuccess: (r) =>
              r.changed || r.commentChanged ? toast.success(r.commentChanged ? "Darstellung aktualisiert – auch im Verlauf des Tickets." : "Darstellung des Originals aktualisiert.") : toast.info("Keine Änderung: Die E-Mail wird bereits so dargestellt."),
          })
        }
      >
        <RefreshCw className={cn("size-3.5", refresh.isPending && "animate-spin")} aria-hidden /> Darstellung neu aus dem Postfach laden
      </Button>
      <span>Fehlt farbiger Text des Absenders? Neu laden übernimmt Farben und Antworten im zitierten Text. Zuordnung und Anhänge bleiben.</span>
    </div>
  );
}

/** „Original anzeigen“ bzw. „E-Mail anzeigen“: die vollständige, bereinigte E-Mail zu einer Nachricht des Verlaufs. */
export function MailMessageDialog({ messageId, open, onOpenChange }: { messageId: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const message = useMailMessage(open ? messageId : null);
  const data = message.data;
  const title = !data ? "E-Mail" : data.direction === "INBOUND" ? "Eingegangene E-Mail" : "Gesendete E-Mail";
  const description = !data
    ? undefined
    : data.direction === "INBOUND"
      ? "Vollständige E-Mail einschließlich zitiertem Verlauf. Entfernte Inhalte wie Bilder aus dem Internet werden nie geladen."
      : data.status === "SENT"
        ? "Genau dieser Inhalt wurde gesendet – der Antworttext mit der Signatur."
        : "Dieser Inhalt ist zum Versand vorgemerkt – der Antworttext mit der Signatur.";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={title} description={description} wide>
        {message.isLoading ? (
          <div className="space-y-3">
            <Skeleton className="h-5 w-2/3" />
            <Skeleton className="h-16" />
            <Skeleton className="h-40" />
          </div>
        ) : null}
        <ErrorNote error={message.error} />
        {data ? <MailMessageView message={data} /> : null}
        {data && data.direction === "INBOUND" && data.ticket && !data.forwardOrigin ? <RefreshFromMailbox messageId={data.id} ticketNumber={data.ticket.number} /> : null}
      </DialogContent>
    </Dialog>
  );
}
