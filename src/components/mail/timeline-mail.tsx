"use client";

import { Check, ChevronRight, Clock, Mail, TriangleAlert } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/misc";
import { mailIsActive, useMailStatus, useRetryMail } from "@/lib/client/mail";
import type { TimelineDto } from "@/lib/client/queries";
import { formatDateTime, formatRelative } from "@/lib/format";
import { formatAddress, summarizeRecipients } from "@/lib/mail-ui";
import { cn } from "@/lib/utils";
import { MailMessageDialog } from "./mail-message";

type TimelineMail = NonNullable<TimelineDto["comments"][number]["mail"]>;
type InboundMail = Extract<TimelineMail, { direction: "INBOUND" }>;
type OutboundMail = Extract<TimelineMail, { direction: "OUTBOUND" }>;

const linkButton = "rounded text-[12px] font-medium text-accent hover:underline";

function RecipientDetails({ to, cc }: { to: TimelineMail["to"]; cc: TimelineMail["cc"] }) {
  return (
    <dl className="mt-1 grid grid-cols-[2rem_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-[12px] [&_dd]:wrap-anywhere [&_dt]:text-ink-3">
      <dt>An</dt>
      <dd>{to.length ? to.map(formatAddress).join(", ") : "–"}</dd>
      {cc.length ? (
        <>
          <dt>CC</dt>
          <dd>{cc.map(formatAddress).join(", ")}</dd>
        </>
      ) : null}
    </dl>
  );
}

function RecipientToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button type="button" onClick={onToggle} aria-expanded={open} className="inline-flex items-center gap-0.5 rounded text-[12px] text-ink-2 hover:text-ink">
      <ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} /> Empfänger
    </button>
  );
}

/** Zeile unter dem Kopf einer per E-Mail eingegangenen Kundennachricht: Absender, Empfänger auf Wunsch, Original. */
export function InboundMailLine({ mail }: { mail: InboundMail }) {
  const [showRecipients, setShowRecipients] = React.useState(false);
  const [originalOpen, setOriginalOpen] = React.useState(false);
  return (
    <div className="mb-1.5 text-[12px] text-ink-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <Mail className="size-3.5 shrink-0 text-ink-3" aria-hidden />
          <span className="wrap-anywhere">von {mail.from.address}</span>
        </span>
        <RecipientToggle open={showRecipients} onToggle={() => setShowRecipients((o) => !o)} />
        <button type="button" className={linkButton} onClick={() => setOriginalOpen(true)}>
          Original anzeigen
        </button>
      </div>
      {mail.forwardedBy ? (
        <p className="mt-0.5 wrap-anywhere text-ink-3" data-testid="forwarded-by">
          per Weiterleitung von {mail.forwardedBy.staffName} übernommen{mail.forwardedBy.originalSentAt ? `; ursprünglich gesendet am ${mail.forwardedBy.originalSentAt}` : ""}
        </p>
      ) : null}
      {showRecipients ? <RecipientDetails to={mail.to} cc={mail.cc} /> : null}
      <MailMessageDialog messageId={mail.messageId} open={originalOpen} onOpenChange={setOriginalOpen} />
    </div>
  );
}

/**
 * Stand des Versands einer per E-Mail gesendeten öffentlichen Antwort: wartet bzw. wird gesendet, gesendet
 * (an wen und wann) oder fehlgeschlagen (mit Grund und „Erneut senden“).
 */
export function OutboundMailLine({ mail, ticketNumber, canRetry }: { mail: OutboundMail; ticketNumber: number; canRetry: boolean }) {
  const [showRecipients, setShowRecipients] = React.useState(false);
  const [mailOpen, setMailOpen] = React.useState(false);
  const retry = useRetryMail(ticketNumber);
  // Ohne aktive Anbindung (nicht eingerichtet oder pausiert) lehnt der Server das erneute Senden ab.
  const status = useMailStatus();
  const mailActive = status.isSuccess ? mailIsActive(status.data) : true;
  const recipients = summarizeRecipients(mail.to);
  const ccNote = mail.cc.length ? ` (+${mail.cc.length} in CC)` : "";
  const viewButton = (
    <button type="button" className={linkButton} onClick={() => setMailOpen(true)}>
      E-Mail anzeigen
    </button>
  );
  const dialog = <MailMessageDialog messageId={mail.messageId} open={mailOpen} onOpenChange={setMailOpen} />;

  if (mail.status === "FAILED") {
    const bounced = mail.statusReason?.startsWith("Unzustellbar") ?? false;
    return (
      <div role="status" data-mail-status="FAILED" className="mb-2 rounded-md border border-danger/30 bg-danger-soft px-2.5 py-2 text-[12px]">
        <p className="flex items-start gap-1.5 font-medium text-danger">
          <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
          <span className="wrap-anywhere">{bounced ? `E-Mail an ${recipients} wurde nicht zugestellt` : `E-Mail an ${recipients} wurde nicht gesendet`}</span>
        </p>
        <p className="mt-0.5 pl-5 text-ink-2 wrap-anywhere">{mail.lastError ?? mail.statusReason ?? "Der Grund ist nicht bekannt."}</p>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 pl-5">
          {canRetry ? (
            <Button
              size="sm"
              disabled={retry.isPending || !mailActive}
              onClick={() => retry.mutate(mail.messageId, { onSuccess: () => toast.success("E-Mail wird erneut gesendet") })}
              title={mailActive ? "Mit unveränderten Empfängern und unverändertem Inhalt erneut senden" : "Erneutes Senden ist erst möglich, wenn die E-Mail-Anbindung wieder aktiv ist."}
            >
              {retry.isPending ? "Wird vorgemerkt …" : "Erneut senden"}
            </Button>
          ) : null}
          <RecipientToggle open={showRecipients} onToggle={() => setShowRecipients((o) => !o)} />
          {viewButton}
        </div>
        {showRecipients ? <div className="pl-5">{<RecipientDetails to={mail.to} cc={mail.cc} />}</div> : null}
        {dialog}
      </div>
    );
  }

  const pending = mail.status === "QUEUED" || mail.status === "SENDING";
  // Nach einem Fehlversuch wartet die E-Mail auf den nächsten automatischen Versuch.
  const delayed = pending && mail.attempts > 0;
  return (
    <div className="mb-1.5 text-[12px] text-ink-2">
      <div role="status" data-mail-status={mail.status} className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
        <span className="inline-flex min-w-0 items-center gap-1.5">
          {pending ? delayed ? <Clock className="size-3.5 shrink-0 text-warn" aria-hidden /> : <Spinner className="size-3.5 shrink-0" /> : <Check className="size-3.5 shrink-0 text-ok" aria-hidden />}
          <span className="wrap-anywhere">
            {pending ? (
              delayed ? (
                <>Versand verzögert – nächster Versuch {mail.nextAttemptAt ? formatRelative(mail.nextAttemptAt) : "in Kürze"}</>
              ) : (
                <>E-Mail an {recipients} wird gesendet …</>
              )
            ) : (
              <>
                Gesendet an {recipients}
                {ccNote}
                {mail.sentAt ? (
                  <>
                    {" · "}
                    <time dateTime={mail.sentAt} title={formatDateTime(mail.sentAt)}>
                      {formatRelative(mail.sentAt)}
                    </time>
                  </>
                ) : null}
              </>
            )}
          </span>
        </span>
        <RecipientToggle open={showRecipients} onToggle={() => setShowRecipients((o) => !o)} />
        {viewButton}
      </div>
      {delayed && mail.statusReason ? <p className="mt-0.5 pl-5 text-ink-3 wrap-anywhere">{mail.statusReason}</p> : null}
      {showRecipients ? <RecipientDetails to={mail.to} cc={mail.cc} /> : null}
      {dialog}
    </div>
  );
}
