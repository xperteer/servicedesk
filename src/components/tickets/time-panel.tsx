"use client";

import { PanelToggle, useSidebarOpen } from "./sidebar-state";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Pause, Pencil, Play, Plus, Square, Trash2, Undo2 } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { TimeStatusBadge } from "@/components/common/badges";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Checkbox, Input, Label, NativeSelect, Textarea } from "@/components/ui/input";
import { ErrorNote } from "@/components/ui/misc";
import { Tip } from "@/components/ui/overlays";
import { useElapsed } from "@/components/workspace/timer-indicator";
import { apiFetch } from "@/lib/client/api";
import { invalidateTime, showError, useMeta, useTimeEntries, useTimers, type TicketDto, type TimeEntriesDto } from "@/lib/client/queries";
import { formatClock, formatDate, formatMinutes, formatMoney, localDayKey, parseDuration } from "@/lib/format";
import { cn } from "@/lib/utils";

type EntryDto = TimeEntriesDto["items"][number];
/** Vorbelegung einer manuellen Buchung, z. B. aus der Dauer einer Fernwartung – der Mitarbeiter prüft und bestätigt. */
/** `remoteConnectionId`: aus einer Direktverbindung von TeamViewer – die Verbindung gilt nach dem Buchen als gebucht. */
export type BookingPreset = { minutes: number; workDate: string; description: string; hint: string; remoteConnectionId?: string };
type BookingMode = { type: "manual"; preset?: BookingPreset } | { type: "timer"; timerId: string; measuredMinutes: number } | { type: "edit"; entry: EntryDto };

/** Buchungsformular – für manuelle Buchungen und zum Abschließen eines Timers. Dauer und Beschreibung bestätigt der Mitarbeiter. */
function BookingForm({ ticket, mode, onDone }: { ticket: TicketDto; mode: BookingMode; onDone: () => void }) {
  const qc = useQueryClient();
  const meta = useMeta();
  const editing = mode.type === "edit" ? mode.entry : null;
  const active = meta.data?.serviceTypes ?? [];
  // Beim Bearbeiten bleibt die Leistungsart der Buchung wählbar, auch wenn sie inzwischen deaktiviert wurde.
  const serviceTypes = editing && !active.some((s) => s.id === editing.serviceType.id) ? [...active, { id: editing.serviceType.id, name: `${editing.serviceType.name} (inaktiv)`, billableByDefault: editing.billable }] : active;
  // Buchungen höchstens einen Tag in der Zukunft (Zeitzonen-Toleranz); einmalig beim Öffnen bestimmt.
  const [maxDay] = React.useState(() => localDayKey(new Date(Date.now() + 86_400_000)));
  const preset = mode.type === "manual" ? mode.preset : undefined;
  const [duration, setDuration] = React.useState(mode.type === "timer" ? String(mode.measuredMinutes) : editing ? String(editing.durationMinutes) : preset ? String(preset.minutes) : "");
  const [workDate, setWorkDate] = React.useState(editing?.workDate ?? preset?.workDate ?? localDayKey());
  const [serviceTypeId, setServiceTypeId] = React.useState(editing?.serviceType.id ?? "");
  const [billable, setBillable] = React.useState<boolean | null>(editing ? editing.billable : null);
  const [description, setDescription] = React.useState(editing?.description ?? preset?.description ?? "");
  const selectedType = serviceTypes.find((s) => s.id === (serviceTypeId || serviceTypes[0]?.id));
  const effectiveBillable = billable ?? selectedType?.billableByDefault ?? true;
  const minutes = parseDuration(duration);

  const save = useMutation({
    mutationFn: () => {
      if (!minutes || minutes < 1) throw new Error("Bitte eine gültige Dauer angeben, z. B. 45, 1:30 oder 1,5h.");
      if (!selectedType) throw new Error("Bitte eine Leistungsart wählen.");
      const common = { serviceTypeId: selectedType.id, description, billable: effectiveBillable, durationMinutes: minutes };
      if (mode.type === "timer") return apiFetch(`/api/v1/timers/${mode.timerId}/stop`, { method: "POST", body: common });
      if (mode.type === "edit") return apiFetch(`/api/v1/time-entries/${mode.entry.id}`, { method: "PATCH", body: { ...common, workDate } });
      return apiFetch("/api/v1/time-entries", { method: "POST", body: { ...common, ticketId: ticket.id, workDate, ...(preset?.remoteConnectionId ? { remoteConnectionId: preset.remoteConnectionId } : {}) } });
    },
    onSuccess: () => {
      invalidateTime(qc, ticket.number);
      toast.success(mode.type === "edit" ? "Buchung geändert" : "Zeit gebucht");
      onDone();
    },
  });

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
      className="space-y-2.5 rounded-lg border border-line bg-canvas p-3"
      aria-label={mode.type === "timer" ? "Timer stoppen und buchen" : mode.type === "edit" ? "Buchung bearbeiten" : "Zeit buchen"}
    >
      <div className="grid grid-cols-2 gap-2">
        <div>
          <Label htmlFor="booking-duration">Dauer</Label>
          <Input id="booking-duration" value={duration} onChange={(e) => setDuration(e.target.value)} placeholder="45 oder 1:30" autoFocus inputMode="text" aria-describedby="booking-duration-hint" />
          <p id="booking-duration-hint" className="mt-1 text-[11px] text-ink-3">
            {mode.type === "timer" ? `Gemessen: ${formatMinutes(mode.measuredMinutes)}` : preset ? preset.hint : minutes ? formatMinutes(minutes) : "Minuten, h:mm oder 1,5h"}
          </p>
        </div>
        {mode.type !== "timer" ? (
          <div>
            <Label htmlFor="booking-date">Datum</Label>
            <Input id="booking-date" type="date" value={workDate} onChange={(e) => setWorkDate(e.target.value)} required max={maxDay} />
          </div>
        ) : null}
      </div>
      <div>
        <Label htmlFor="booking-type">Leistungsart</Label>
        <NativeSelect
          id="booking-type"
          value={selectedType?.id ?? ""}
          onChange={(e) => {
            setServiceTypeId(e.target.value);
            setBillable(null);
          }}
        >
          {serviceTypes.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div>
        <Label htmlFor="booking-description">Tätigkeit</Label>
        <Textarea id="booking-description" value={description} onChange={(e) => setDescription(e.target.value)} required minLength={3} maxLength={2000} rows={2} placeholder="z. B. Analyse Service-Layer-Fehler und Korrektur der Anmeldedaten" />
      </div>
      <label className="flex items-center gap-2">
        <Checkbox checked={effectiveBillable} onChange={(e) => setBillable(e.target.checked)} /> Abrechenbar
      </label>
      <ErrorNote error={save.error} />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onDone}>
          Abbrechen
        </Button>
        <Button type="submit" variant="primary" size="sm" disabled={save.isPending}>
          {mode.type === "timer" ? "Stoppen und buchen" : mode.type === "edit" ? "Änderung speichern" : "Zeit buchen"}
        </Button>
      </div>
    </form>
  );
}

export type TimePanelHandle = { toggleTimer: () => void; bookPreset: (preset: BookingPreset) => void };

/** Zeiterfassung am Ticket: expliziter Timer, manuelle Buchungen, Freigabe. */
export const TimePanel = React.forwardRef<TimePanelHandle, { ticket: TicketDto }>(function TimePanel({ ticket }, ref) {
  const qc = useQueryClient();
  const timers = useTimers();
  const timer = timers.data?.timers.find((t) => t.ticket.id === ticket.id);
  const elapsed = useElapsed(timer, timers.dataUpdatedAt);
  const entries = useTimeEntries({ filter: { ticketId: ticket.id }, pageSize: 100 });
  const [booking, setBooking] = React.useState<BookingMode | null>(null);
  const sectionRef = React.useRef<HTMLElement>(null);
  const confirm = useConfirm();
  const done = () => invalidateTime(qc, ticket.number);

  const start = useMutation({ mutationFn: () => apiFetch("/api/v1/timers", { method: "POST", body: { ticketId: ticket.id } }), onSuccess: done, onError: showError });
  const pause = useMutation({ mutationFn: (id: string) => apiFetch(`/api/v1/timers/${id}/pause`, { method: "POST" }), onSuccess: done, onError: showError });
  const discard = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/timers/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      done();
      toast.success("Timer verworfen");
    },
    onError: showError,
  });
  const approval = useMutation({
    mutationFn: ({ id, approve }: { id: string; approve: boolean }) => apiFetch("/api/v1/time-entries/approval", { method: "POST", body: { ids: [id], approve } }),
    onSuccess: done,
    onError: showError,
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/time-entries/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      done();
      toast.success("Buchung gelöscht");
    },
    onError: showError,
  });

  const [open, setOpen] = useSidebarOpen("zeit");

  React.useImperativeHandle(ref, () => ({
    toggleTimer: () => {
      if (timer?.state === "RUNNING") pause.mutate(timer.id);
      else start.mutate();
    },
    bookPreset: (preset) => {
      setOpen(true);
      setBooking({ type: "manual", preset });
      requestAnimationFrame(() => sectionRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
    },
  }));

  const running = timer?.state === "RUNNING";
  const totals = entries.data?.totals;

  return (
    <section ref={sectionRef} aria-labelledby="time-panel-title" className="border-b border-line px-4 py-3.5">
      <div className="mb-2.5 flex items-center justify-between">
        <h2 id="time-panel-title" className="font-semibold">
          Zeiterfassung
        </h2>
        {totals && totals.durationMinutes > 0 ? (
          <span className="tnum text-[12px] text-ink-2" title="Geleistet / abrechenbar">
            {formatMinutes(totals.durationMinutes)} geleistet, {formatMinutes(totals.billableMinutes)} abrechenbar
          </span>
        ) : null}
        <PanelToggle open={open} onToggle={() => setOpen(!open)} controls="time-panel-body" label="Zeiterfassung" />
      </div>

      <div id="time-panel-body" hidden={!open}>

      {/* Timer */}
      <div className={cn("flex items-center gap-2 rounded-lg border px-2.5 py-2", running ? "border-accent/40 bg-accent-soft" : "border-line bg-surface")}>
        <span className={cn("tnum min-w-[4.6rem] text-[15px] font-semibold", running ? "text-accent" : timer ? "text-ink" : "text-ink-3")} aria-live="off" aria-label="Timer">
          {formatClock(elapsed)}
        </span>
        <div className="ml-auto flex items-center gap-1">
          {!timer ? (
            <Button size="sm" onClick={() => start.mutate()} disabled={start.isPending}>
              <Play /> Timer starten
            </Button>
          ) : (
            <>
              {running ? (
                <Tip label="Pausieren" shortcut="T">
                  <Button size="icon-sm" onClick={() => pause.mutate(timer.id)} aria-label="Timer pausieren">
                    <Pause />
                  </Button>
                </Tip>
              ) : (
                <Tip label="Fortsetzen" shortcut="T">
                  <Button size="icon-sm" onClick={() => start.mutate()} aria-label="Timer fortsetzen">
                    <Play />
                  </Button>
                </Tip>
              )}
              <Button size="sm" variant="primary" onClick={() => setBooking({ type: "timer", timerId: timer.id, measuredMinutes: Math.max(1, Math.ceil(elapsed / 60)) })}>
                <Square /> Stoppen und buchen
              </Button>
              <Tip label="Timer verwerfen">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  onClick={async () => {
                    if (await confirm({ title: "Timer verwerfen?", description: `Die gemessene Zeit (${formatClock(elapsed)}) geht verloren und wird nicht gebucht.`, confirmLabel: "Timer verwerfen", danger: true })) discard.mutate(timer.id);
                  }}
                  aria-label="Timer verwerfen"
                >
                  <Trash2 />
                </Button>
              </Tip>
            </>
          )}
        </div>
      </div>
      {!timer && !booking ? <p className="mt-1.5 text-[11px] text-ink-3">Es zählt nur, was Sie starten: Ein geöffnetes Ticket erzeugt keine Arbeitszeit.</p> : null}

      {booking ? (
        <div className="mt-2.5">
          <BookingForm key={booking.type === "timer" ? booking.timerId : booking.type === "edit" ? booking.entry.id : `manual-${booking.preset?.description ?? ""}-${booking.preset?.minutes ?? ""}`} ticket={ticket} mode={booking} onDone={() => setBooking(null)} />
        </div>
      ) : (
        <Button variant="ghost" size="sm" className="mt-2 -ml-1.5" onClick={() => setBooking({ type: "manual" })}>
          <Plus /> Zeit manuell buchen
        </Button>
      )}

      {/* Buchungen */}
      {entries.data?.items.length ? (
        <ul className="mt-3 space-y-2" aria-label="Zeitbuchungen">
          {entries.data.items.map((e) => (
            <li key={e.id} className="group rounded-md border border-line bg-surface px-2.5 py-2">
              <div className="flex items-center gap-2">
                <span className="tnum font-medium">{formatMinutes(e.durationMinutes)}</span>
                {e.billable ? (
                  e.billableMinutes !== e.durationMinutes ? <span className="tnum text-[12px] text-ink-3" title="Abrechenbar nach Rundungsregel des Vertrags">→ {formatMinutes(e.billableMinutes)}</span> : null
                ) : (
                  <span className="text-[12px] text-ink-3">nicht abrechenbar</span>
                )}
                <TimeStatusBadge status={e.status} />
                <span className="ml-auto flex items-center gap-0.5">
                  {e.canApprove && e.status === "DRAFT" ? (
                    <Tip label="Freigeben">
                      <Button size="icon-sm" variant="ghost" onClick={() => approval.mutate({ id: e.id, approve: true })} aria-label="Buchung freigeben">
                        <Check />
                      </Button>
                    </Tip>
                  ) : null}
                  {e.canApprove && e.status === "APPROVED" ? (
                    <Tip label="Freigabe zurücknehmen">
                      <Button size="icon-sm" variant="ghost" onClick={() => approval.mutate({ id: e.id, approve: false })} aria-label="Freigabe zurücknehmen">
                        <Undo2 />
                      </Button>
                    </Tip>
                  ) : null}
                  {e.canEdit ? (
                    <Tip label="Bearbeiten">
                      <Button size="icon-sm" variant="ghost" onClick={() => setBooking({ type: "edit", entry: e })} aria-label="Buchung bearbeiten">
                        <Pencil />
                      </Button>
                    </Tip>
                  ) : null}
                  {e.canEdit ? (
                    <Tip label="Löschen">
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        onClick={async () => {
                          if (await confirm({ title: "Zeitbuchung löschen?", description: `${formatMinutes(e.durationMinutes)} vom ${formatDate(e.workDate)}: ${e.description}`, confirmLabel: "Buchung löschen", danger: true })) remove.mutate(e.id);
                        }}
                        aria-label="Buchung löschen"
                      >
                        <Trash2 />
                      </Button>
                    </Tip>
                  ) : null}
                </span>
              </div>
              <p className="mt-0.5 text-ink-2">{e.description}</p>
              <p className="mt-0.5 text-[11px] text-ink-3">
                {formatDate(e.workDate)}, {e.user.name}, {e.serviceType.name}
                {e.billable ? `, ${formatMoney(e.amountCents)}` : ""}
              </p>
            </li>
          ))}
        </ul>
      ) : null}
      </div>
    </section>
  );
});
