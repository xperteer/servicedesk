"use client";

import { PanelToggle, useSidebarOpen } from "./sidebar-state";
import { Clock, Copy, ExternalLink, Globe, MailPlus, MonitorSmartphone, Power } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Checkbox } from "@/components/ui/input";
import { ErrorNote } from "@/components/ui/misc";
import { showError, useCan, type TicketDto } from "@/lib/client/queries";
import { TeamViewerId } from "@/components/common/teamviewer-id";
import { useOrganizationDiagnosis } from "@/lib/client/monitoring";
import { useCreateRemoteSession, useRemoteSessions, useTicketRemoteConnections, useUpdateRemoteSession, type RemoteSessionDto } from "@/lib/client/teamviewer";
import { TicketRemoteConnections } from "@/components/time/remote-connections";
import { formatDateTime, formatMinutes, localDayKey } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { BookingPreset } from "./time-panel";

type Props = {
  ticket: TicketDto;
  /** Einladung (Link für den Kunden) als Entwurf in den Antwort-Editor – gesendet wird nur durch den Mitarbeiter. */
  onInsertInvitation: (html: string) => void;
  /** Zeitbuchung mit der Dauer der Fernwartung vorbelegen. */
  onBookTime: (preset: BookingPreset) => void;
};

function stateOf(s: RemoteSessionDto): { label: string; tone: string } {
  if (s.state === "CLOSED") return { label: "Beendet", tone: "bg-surface-2 text-ink-2" };
  if (s.connection && !s.connection.endedAt) return { label: "Verbunden", tone: "bg-ok-soft text-ok" };
  if (s.connection)
    return {
      label: "Offen · war verbunden",
      tone: "bg-accent-soft text-accent",
    };
  return { label: "Wartet auf Kunden", tone: "bg-accent-soft text-accent" };
}

function SessionCard({ session, ticket, canWrite, onInsertInvitation, onBookTime }: { session: RemoteSessionDto; ticket: TicketDto; canWrite: boolean } & Omit<Props, "ticket">) {
  const update = useUpdateRemoteSession(ticket.number);
  const confirm = useConfirm();
  const state = stateOf(session);
  const open = session.state === "OPEN";
  const suggestion = session.timeSuggestion;
  return (
    <li className="rounded-lg border border-line bg-surface px-3 py-2.5" data-remote-session={session.code}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="tnum font-medium">{session.code}</span>
        <span className={cn("inline-flex h-5 items-center rounded px-1.5 text-[11px] font-medium", state.tone)}>{state.label}</span>
      </div>
      <p className="mt-0.5 text-[12px] text-ink-3">
        {session.createdBy}, {formatDateTime(session.createdAt)}
        {session.endCustomerName ? ` · für ${session.endCustomerName}` : ""}
      </p>
      {session.connection ? (
        <p className="mt-1 text-[12px] text-ink-2">
          Verbunden {formatDateTime(session.connection.startedAt)}
          {session.connection.endedAt ? ` – ${formatDateTime(session.connection.endedAt)}` : " (läuft)"}
          {session.connection.minutes ? `, ${formatMinutes(session.connection.minutes)}` : ""}
          {session.connection.count > 1 ? ` in ${session.connection.count} Verbindungen` : ""}
        </p>
      ) : null}
      {session.state === "CLOSED" && session.closedAt ? (
        <p className="mt-0.5 text-[12px] text-ink-3">
          Beendet {formatDateTime(session.closedAt)}
          {session.closedBy ? ` von ${session.closedBy}` : " in TeamViewer"}
        </p>
      ) : null}
      {session.syncError ? <p className="mt-1 text-[12px] text-danger">Abgleich: {session.syncError}</p> : null}

      {open ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          <a href={session.supporterLink} target="_blank" rel="noopener noreferrer" title="Öffnet die Sitzung in Ihrem TeamViewer" className={buttonVariants({ size: "sm", variant: "primary" })}>
            <ExternalLink /> Verbinden
          </a>
          {session.webSupporterLink ? (
            <a href={session.webSupporterLink} target="_blank" rel="noopener noreferrer" title="Sitzung im Browser (TeamViewer Web Client)" className={buttonVariants({ size: "sm" })}>
              <Globe /> Im Browser
            </a>
          ) : null}
          {canWrite ? (
            <Button size="sm" onClick={() => onInsertInvitation(session.invitation.html)} title={`Einladung (${session.invitation.language === "EN" ? "englisch" : "deutsch"}) als Entwurf in die Antwort einfügen`}>
              <MailPlus /> Einladung einfügen
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              void navigator.clipboard.writeText(session.endCustomerLink);
              toast.success("Link für den Kunden kopiert");
            }}
          >
            <Copy /> Kunden-Link
          </Button>
        </div>
      ) : null}

      {open && canWrite ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <label className="flex items-center gap-2 text-[12px] text-ink-2">
            <Checkbox checked={session.shownInPortal} disabled={update.isPending} onChange={(e) => update.mutate({ id: session.id, showInPortal: e.target.checked }, { onError: showError })} />
            Im Kundenportal anzeigen
          </label>
          <Button
            size="sm"
            variant="ghost"
            disabled={update.isPending}
            onClick={async () => {
              const ok = await confirm({
                title: `Fernwartung ${session.code} beenden?`,
                description: "Der Servicefall wird in TeamViewer geschlossen; der Link des Kunden funktioniert danach nicht mehr. Eine laufende Verbindung bleibt davon unberührt.",
                confirmLabel: "Beenden",
              });
              if (ok)
                update.mutate(
                  { id: session.id, close: true },
                  {
                    onSuccess: () => toast.success("Fernwartung beendet"),
                    onError: showError,
                  },
                );
            }}
          >
            <Power /> Beenden
          </Button>
        </div>
      ) : null}

      {suggestion && canWrite ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md bg-surface-2 px-2.5 py-1.5">
          <span className="text-[12px] text-ink-2">
            Zeitvorschlag: <span className="tnum font-medium text-ink">{formatMinutes(suggestion.minutes)}</span> {suggestion.source === "report" ? "(Verbindungsbericht)" : "(Anlegen bis Beenden)"}
          </span>
          {session.timeBooked ? (
            <span className="text-[12px] font-medium text-ok">Gebucht</span>
          ) : (
            <Button
              size="sm"
              onClick={() =>
                onBookTime({
                  minutes: suggestion.minutes,
                  workDate: localDayKey(new Date(suggestion.workDate)),
                  description: suggestion.description,
                  hint: suggestion.source === "report" ? `Aus dem Verbindungsbericht: ${formatMinutes(suggestion.minutes)}` : `Von Anlegen bis Beenden: ${formatMinutes(suggestion.minutes)}`,
                })
              }
            >
              <Clock /> Zeit übernehmen
            </Button>
          )}
        </div>
      ) : null}
    </li>
  );
}

/** Fernwartung am Ticket: Servicefall in TeamViewer anlegen, verbinden, Einladung als Entwurf, Zeitvorschlag. */
export function RemotePanel({ ticket, onInsertInvitation, onBookTime }: Props) {
  const remote = useRemoteSessions(ticket.number, ticket.deletedAt === null);
  // Rechner des Kunden mit TeamViewer (vom Monitoring-Agenten gemeldet) – direkt verbinden.
  const diagnosis = useOrganizationDiagnosis(ticket.organization.id);
  const machines = (diagnosis.data?.agents ?? []).flatMap((a) => (a.inventory?.teamViewer ? [{ id: a.id, name: a.name, hostname: a.hostname, status: a.status, teamViewer: a.inventory.teamViewer }] : []));
  const create = useCreateRemoteSession(ticket.number);
  const canWrite = useCan("ticket.write");
  const canBook = useCan("time.write");
  // Direktverbindungen (TeamViewer ohne Servicefall) zum Kunden – „Zeit übernehmen“.
  // Nur mit eingeschaltetem TeamViewer – sonst gibt es keine, und die Abfrage entfällt.
  const direct = useTicketRemoteConnections(ticket.number, ticket.deletedAt === null && canBook && remote.data?.enabled === true);
  const directCount = direct.data?.connections.length ?? 0;
  const [starting, setStarting] = React.useState(false);
  const [showInPortal, setShowInPortal] = React.useState(true);
  const [insertInvitation, setInsertInvitation] = React.useState(true);
  const [open, setOpen] = useSidebarOpen("fernwartung");
  const data = remote.data;
  const sessionsVisible = Boolean(data && (data.enabled || data.sessions.length > 0));
  if (!sessionsVisible && machines.length === 0 && directCount === 0) return null;
  const closed = ticket.status === "CLOSED" || ticket.deletedAt !== null;
  const canStart = canWrite && Boolean(data?.enabled) && !closed;
  const anyOpen = Boolean(data?.sessions.some((s) => s.state === "OPEN"));

  return (
    <section aria-labelledby="remote-panel-title" className="border-b border-line px-4 py-3.5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 id="remote-panel-title" className="flex items-center gap-1.5 font-semibold">
          <MonitorSmartphone className="size-4 text-ink-3" aria-hidden /> Fernwartung
        </h2>
        {canStart && !starting ? (
          <Button size="sm" variant={anyOpen ? "secondary" : "primary"} onClick={() => setStarting(true)}>
            Fernwartung starten
          </Button>
        ) : null}
        <PanelToggle open={open} onToggle={() => setOpen(!open)} controls="remote-panel-body" label="Fernwartung" />
      </div>

      <div id="remote-panel-body" hidden={!open}>

      {starting ? (
        <form
          className="mb-2.5 space-y-2 rounded-lg border border-line bg-canvas p-3"
          aria-label="Fernwartung starten"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate(
              { showInPortal },
              {
                onSuccess: (session) => {
                  setStarting(false);
                  if (insertInvitation) onInsertInvitation(session.invitation.html);
                  toast.success(`Servicefall ${session.code} angelegt`, {
                    description: insertInvitation ? "Einladung als Entwurf in die Antwort eingefügt – bitte prüfen und selbst senden." : undefined,
                    duration: 8000,
                  });
                },
              },
            );
          }}
        >
          <p className="text-[12px] text-ink-2">Legt einen Servicefall in TeamViewer an. Übermittelt werden nur Ticketnummer, Betreff sowie Name und E-Mail des Ansprechpartners.</p>
          <label className="flex items-center gap-2">
            <Checkbox checked={insertInvitation} onChange={(e) => setInsertInvitation(e.target.checked)} /> Einladung als Entwurf in die Antwort einfügen
          </label>
          <label className="flex items-center gap-2">
            <Checkbox checked={showInPortal} onChange={(e) => setShowInPortal(e.target.checked)} /> Link im Kundenportal anzeigen
          </label>
          <ErrorNote error={create.error} />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setStarting(false)}>
              Abbrechen
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={create.isPending}>
              {create.isPending ? "Wird angelegt …" : "Servicefall anlegen"}
            </Button>
          </div>
        </form>
      ) : null}

      {machines.length > 0 ? (
        <ul className="mb-2.5 space-y-1.5" aria-label="Rechner des Kunden mit TeamViewer" data-testid="remote-machines">
          {machines.map((m) => (
            <li key={m.id} className="rounded-md border border-line bg-canvas px-2.5 py-1.5">
              <span className="flex items-center gap-1.5 text-[12px] font-medium">
                <span className={cn("size-1.5 shrink-0 rounded-full", m.status === "online" ? "bg-ok" : "bg-ink-3")} aria-hidden />
                <span className="truncate">{m.name}</span>
                {m.hostname && m.hostname !== m.name ? <span className="truncate font-normal text-ink-3">{m.hostname}</span> : null}
              </span>
              <TeamViewerId id={m.teamViewer.id} version={m.teamViewer.version} />
            </li>
          ))}
        </ul>
      ) : null}
      {data && !data.enabled && data.reason && sessionsVisible ? <p className="mb-2 text-[12px] text-ink-3">{data.reason}</p> : null}
      {!data || !sessionsVisible ? null : data.sessions.length > 0 ? (
        <ul className="space-y-2" aria-label="Fernwartungen">
          {data.sessions.map((s) => (
            <SessionCard key={s.id} session={s} ticket={ticket} canWrite={canWrite && !closed} onInsertInvitation={onInsertInvitation} onBookTime={onBookTime} />
          ))}
        </ul>
      ) : !starting ? (
        <p className="text-[12px] text-ink-3">Der Kunde verbindet sich über einen Link – ohne ID und Kennwort.</p>
      ) : null}
      {directCount > 0 ? <TicketRemoteConnections ticketNumber={ticket.number} canBook={canBook && ticket.deletedAt === null} onBookTime={onBookTime} /> : null}
      </div>
    </section>
  );
}
