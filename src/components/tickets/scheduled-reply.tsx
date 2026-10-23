"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, PauseCircle, Pencil, Send, X } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { RichHtml } from "@/components/common/rich-html";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Field, Input } from "@/components/ui/input";
import { ErrorNote } from "@/components/ui/misc";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/overlays";
import { apiFetch } from "@/lib/client/api";
import { invalidateTicket, showError, type TimelineDto } from "@/lib/client/queries";
import { formatBytes } from "@/lib/format";
import { STATUS_LABEL } from "@/lib/labels";
import { summarizeRecipients } from "@/lib/mail-ui";
import { formatSendAt, toLocalInputValue } from "@/lib/schedule-presets";
import { cn } from "@/lib/utils";

export type ScheduledDto = TimelineDto["scheduled"][number];

/** Inhalt einer geplanten Antwort für „Bearbeiten“ (zurück in den Editor). */
export type ScheduledDraft = { bodyHtml: string; email: { to: string[]; cc: string[] } | null; setStatus: string | null; attachments: { id: string; fileName: string; sizeBytes: number }[] };

/** „Zeitpunkt wählen …“: Datum und Uhrzeit für „Senden um …“. */
export function ScheduleDialog({ open, onOpenChange, onSchedule, pending }: { open: boolean; onOpenChange: (open: boolean) => void; onSchedule: (at: Date) => void; pending: boolean }) {
  const [value, setValue] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setValue(toLocalInputValue(new Date(Date.now() + 60 * 60_000)));
          setError(null);
        }
        onOpenChange(next);
      }}
    >
      <DialogContent title="Senden um …" description="Die Antwort wird zum gewählten Zeitpunkt gesendet. Antwortet der Kunde vorher, wird sie angehalten und Sie werden benachrichtigt.">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const at = new Date(value);
            if (Number.isNaN(at.getTime()) || at.getTime() < Date.now() + 60_000) {
              setError("Bitte einen Zeitpunkt in der Zukunft wählen (mindestens eine Minute).");
              return;
            }
            onSchedule(at);
          }}
        >
          <Field label="Datum und Uhrzeit">
            <Input type="datetime-local" value={value} min={toLocalInputValue(new Date())} onChange={(e) => setValue(e.target.value)} required autoFocus className="max-w-60" />
          </Field>
          <ErrorNote error={error} className="mt-2" />
          <DialogFooter>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Abbrechen
            </Button>
            <Button type="submit" variant="primary" disabled={pending}>
              <CalendarClock /> Senden planen
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Geplante Antwort im Verlauf: „Geplant für …“ bzw. „Pausiert“ mit „Jetzt senden“, „Bearbeiten“ und „Abbrechen“.
 * Für das Team sichtbar, für den Kunden nicht – sie ist noch keine Nachricht des Tickets.
 */
export function ScheduledReplyCard({ reply, ticketNumber, onEdit, readOnly }: { reply: ScheduledDto; ticketNumber: number; onEdit?: (draft: ScheduledDraft) => void; readOnly: boolean }) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const base = `/api/v1/tickets/${ticketNumber}/scheduled-replies/${reply.id}`;
  const sendNow = useMutation({
    mutationFn: () => apiFetch(`${base}/send`, { method: "POST" }),
    onSuccess: () => {
      invalidateTicket(qc, ticketNumber);
      void qc.invalidateQueries({ queryKey: ["mail"] });
      toast.success("Antwort gesendet");
    },
    onError: (err) => {
      invalidateTicket(qc, ticketNumber);
      showError(err);
    },
  });
  const cancel = useMutation({
    mutationFn: (edit: boolean) => apiFetch<ScheduledDraft>(`${base}${edit ? "?edit=1" : ""}`, { method: "DELETE" }),
    onSuccess: (draft, edit) => {
      invalidateTicket(qc, ticketNumber);
      if (edit) {
        onEdit?.(draft);
        toast.success("Antwort zum Bearbeiten in den Editor geholt – zum Senden neu planen oder direkt senden");
      } else toast.success("Geplante Antwort abgebrochen");
    },
    onError: showError,
  });
  const paused = reply.status === "PAUSED";
  const failed = reply.status === "FAILED";
  const sending = reply.status === "SENDING";
  const busy = sendNow.isPending || cancel.isPending || sending;
  const heading = sending ? "Wird gesendet …" : paused ? "Pausiert" : failed ? "Nicht gesendet" : `Geplant für ${formatSendAt(reply.sendAt)}`;
  return (
    <li className="flex gap-3" data-scheduled={reply.status}>
      <span className={cn("mt-0.5 flex size-[30px] shrink-0 items-center justify-center rounded-full", paused || failed ? "bg-danger-soft text-danger" : "bg-accent-soft text-accent")} aria-hidden>
        {paused ? <PauseCircle className="size-4" /> : <CalendarClock className="size-4" />}
      </span>
      <article className="min-w-0 flex-1 rounded-lg border border-dashed border-line-strong bg-surface px-3.5 py-2.5" aria-label={`Geplante Antwort von ${reply.author.name}`}>
        <header className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className={cn("font-semibold", (paused || failed) && "text-danger")}>{heading}</span>
          <span className="text-[12px] text-ink-3">
            Öffentliche Antwort von {reply.author.name}
            {reply.email ? ` · per E-Mail an ${summarizeRecipients(reply.email.to)}` : " · nur dokumentiert"}
            {reply.setStatus ? ` · danach „${STATUS_LABEL[reply.setStatus]}“` : ""}
          </span>
          {paused || failed ? <span className="text-[12px] text-ink-3">(geplant für {formatSendAt(reply.sendAt)})</span> : null}
        </header>
        {reply.statusReason && (paused || failed) ? (
          <p role="alert" className="mb-1.5 rounded-md bg-danger-soft px-2.5 py-1.5 text-[12px] text-danger">
            {reply.statusReason}
          </p>
        ) : (
          <p className="mb-1.5 text-[12px] text-ink-3">Für den Kunden noch nicht sichtbar. Antwortet er vorher, wird sie angehalten.</p>
        )}
        <RichHtml html={reply.bodyHtml} className="text-ink-2" />
        {reply.attachments.length ? (
          <p className="mt-1.5 text-[12px] text-ink-3">Anhänge: {reply.attachments.map((a) => `${a.fileName} (${formatBytes(a.sizeBytes)})`).join(", ")}</p>
        ) : null}
        {reply.mine && !readOnly ? (
          <div className="mt-2 flex flex-wrap gap-1.5">
            <Button
              size="sm"
              variant="primary"
              disabled={busy}
              onClick={async () => {
                if (paused && !(await confirm({ title: "Trotz Antwort des Kunden senden?", description: "Der Kunde hat nach dem Planen geschrieben. Prüfen Sie, ob die Antwort noch passt.", confirmLabel: "Jetzt senden" }))) return;
                sendNow.mutate();
              }}
            >
              <Send /> Jetzt senden
            </Button>
            <Button size="sm" disabled={busy} onClick={() => cancel.mutate(true)}>
              <Pencil /> Bearbeiten
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={async () => {
                if (await confirm({ title: "Geplante Antwort abbrechen?", description: "Die Antwort wird nicht gesendet; der Text geht verloren.", confirmLabel: "Antwort abbrechen", danger: true })) cancel.mutate(false);
              }}
            >
              <X /> Abbrechen
            </Button>
          </div>
        ) : null}
      </article>
    </li>
  );
}
