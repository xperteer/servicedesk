"use client";

import { Clock, EyeOff, RotateCcw } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox, NativeSelect } from "@/components/ui/input";
import { EmptyState, ErrorNote, Skeleton } from "@/components/ui/misc";
import { showError, useMeta } from "@/lib/client/queries";
import { useRemoteConnections, useTicketRemoteConnections, useUpdateRemoteConnection, type RemoteConnectionDto } from "@/lib/client/teamviewer";
import { formatDateTime, formatMinutes, localDayKey } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { BookingPreset } from "@/components/tickets/time-panel";

/**
 * Direktverbindungen von TeamViewer (docs/TEAMVIEWER.md): Fernwartungen ohne Servicefall aus den Verbindungsberichten.
 *  - Zeiterfassung → „Fernwartungen“: eigene (oder alle) offenen Verbindungen, Kunde zuordnen, verwerfen.
 *  - Am Ticket (Fernwartung): offene Verbindungen zum Kunden mit „Zeit übernehmen“.
 */

const MATCHED_LABEL: Record<string, string> = {
  AGENT: "über die TeamViewer-ID des Monitoring-Agenten",
  DEVICE: "Gerät früher diesem Kunden zugeordnet",
  GROUP: "TeamViewer-Gruppe heißt wie der Kunde",
  MANUAL: "von Hand zugeordnet",
};

function target(c: RemoteConnectionDto): string {
  return c.deviceName ?? c.groupName ?? "Unbekanntes Gerät";
}

function OrganizationSelect({ connection }: { connection: RemoteConnectionDto }) {
  const meta = useMeta();
  const update = useUpdateRemoteConnection();
  const orgs = meta.data?.organizations ?? [];
  return (
    <NativeSelect
      aria-label={`Kunde für die Verbindung zu ${target(connection)}`}
      className="h-7 w-52 max-w-full text-[12px]"
      value={connection.organization?.id ?? ""}
      disabled={update.isPending}
      onChange={(e) =>
        e.target.value &&
        update.mutate(
          { id: connection.id, organizationId: e.target.value },
          { onSuccess: () => toast.success("Kunde zugeordnet – künftige Verbindungen zu diesem Gerät gehen direkt an ihn."), onError: showError },
        )
      }
    >
      <option value="">{connection.organization ? connection.organization.name : "Kunde wählen …"}</option>
      {orgs.map((o) => (
        <option key={o.id} value={o.id}>
          {o.name}
        </option>
      ))}
    </NativeSelect>
  );
}

function StatusButton({ connection }: { connection: RemoteConnectionDto }) {
  const update = useUpdateRemoteConnection();
  if (connection.status === "BOOKED") return null;
  const ignore = connection.status === "OPEN";
  return (
    <Button
      size="sm"
      variant="ghost"
      disabled={update.isPending}
      title={ignore ? "Nicht buchen (z. B. intern, privat oder schon anders gebucht)" : "Wieder als offen führen"}
      onClick={() => update.mutate({ id: connection.id, status: ignore ? "IGNORED" : "OPEN" }, { onSuccess: () => toast.success(ignore ? "Verbindung verworfen" : "Verbindung wieder offen"), onError: showError })}
    >
      {ignore ? <EyeOff /> : <RotateCcw />} {ignore ? "Ignorieren" : "Wieder öffnen"}
    </Button>
  );
}

/** Zeiterfassung → Reiter „Fernwartungen“. */
export function RemoteConnectionsTab() {
  const [status, setStatus] = React.useState<"OPEN" | "BOOKED" | "IGNORED">("OPEN");
  const [mine, setMine] = React.useState(true);
  const list = useRemoteConnections(status, mine);
  const data = list.data;
  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-line bg-surface px-4 py-2">
        <div role="radiogroup" aria-label="Status" className="flex gap-1">
          {(
            [
              ["OPEN", "Ohne Buchung"],
              ["BOOKED", "Gebucht"],
              ["IGNORED", "Ignoriert"],
            ] as const
          ).map(([key, label]) => (
            <Button key={key} size="sm" variant={status === key ? "secondary" : "ghost"} role="radio" aria-checked={status === key} onClick={() => setStatus(key)}>
              {label}
            </Button>
          ))}
        </div>
        <label className="flex items-center gap-2 text-[12px]">
          <Checkbox checked={mine} onChange={(e) => setMine(e.target.checked)} /> Nur meine
        </label>
        <span className="ml-auto text-[12px] text-ink-3">{data?.syncedAt ? `Verbindungsberichte bis ${formatDateTime(data.syncedAt)} eingelesen` : null}</span>
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-auto bg-surface">
        <ErrorNote error={list.error} className="m-3" />
        {data?.error ? <ErrorNote error={new Error(`Letzter Abruf bei TeamViewer: ${data.error}`)} className="m-3" /> : null}
        {data && !data.active ? (
          <p className="m-4 max-w-2xl text-[13px] text-ink-2">
            Die Erfassung der Direktverbindungen ist nicht aktiv. Sie braucht die TeamViewer-Anbindung mit Verbindungsberichten (Verwaltung → TeamViewer, „Direktverbindungen erfassen“).
          </p>
        ) : null}
        {mine && data && data.unknownUser > 0 && status === "OPEN" ? (
          <p className="mx-4 mt-3 text-[12px] text-ink-3">
            {data.unknownUser} offene Verbindung(en) ohne erkannten Mitarbeiter – zu sehen ohne „Nur meine“. Zugeordnet wird über die E-Mail-Adresse des TeamViewer-Kontos.
          </p>
        ) : null}
        {!data ? (
          <Skeleton className="m-4 h-32" />
        ) : data.connections.length === 0 ? (
          <EmptyState title={status === "OPEN" ? "Keine Fernwartung ohne Buchung" : "Keine Einträge"} hint={status === "OPEN" ? "Direktverbindungen über TeamViewer erscheinen hier, bis sie gebucht oder ignoriert sind." : undefined} />
        ) : (
          <table className="w-full border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-line text-[12px] text-ink-3">
                <th className="py-2 pl-4 font-medium">Beginn</th>
                <th className="py-2 text-right font-medium">Dauer</th>
                <th className="py-2 pl-4 font-medium">Gerät</th>
                <th className="py-2 pl-4 font-medium">Kunde</th>
                <th className="py-2 pl-4 font-medium">Ticket</th>
                {!mine ? <th className="py-2 pl-4 font-medium">Mitarbeiter</th> : null}
                <th className="py-2 pr-4" />
              </tr>
            </thead>
            <tbody>
              {data.connections.map((c) => (
                <tr key={c.id} className="border-b border-line align-top last:border-0" data-testid="remote-connection-row">
                  <td className="py-2 pl-4 whitespace-nowrap">{formatDateTime(c.startedAt)}</td>
                  <td className="tnum py-2 text-right whitespace-nowrap">{formatMinutes(c.minutes)}</td>
                  <td className="py-2 pl-4">
                    <span className="block">{target(c)}</span>
                    {c.groupName && c.deviceName ? <span className="block text-[12px] text-ink-3">Gruppe {c.groupName}</span> : null}
                    {c.notes ? <span className="mt-0.5 block max-w-sm text-[12px] whitespace-pre-line text-ink-2">„{c.notes}“</span> : null}
                  </td>
                  <td className="py-2 pl-4">
                    {status === "OPEN" ? <OrganizationSelect connection={c} /> : (c.organization?.name ?? "–")}
                    {c.organization && c.matchedBy ? <span className="mt-0.5 block text-[11px] text-ink-3">{MATCHED_LABEL[c.matchedBy]}</span> : null}
                  </td>
                  <td className="py-2 pl-4">
                    {c.bookedTicketNumber ? (
                      <Link className="text-accent hover:underline" href={`/tickets/${c.bookedTicketNumber}`}>
                        #{c.bookedTicketNumber}
                      </Link>
                    ) : c.suggestedTicket ? (
                      <Link className="text-accent hover:underline" href={`/tickets/${c.suggestedTicket.number}`} title="Vorschlag – am Ticket unter „Fernwartung“ buchen">
                        #{c.suggestedTicket.number} {c.suggestedTicket.subject}
                      </Link>
                    ) : c.organization ? (
                      <Link className="text-accent hover:underline" href={`/customers/${c.organization.id}`}>
                        Ticket beim Kunden wählen
                      </Link>
                    ) : (
                      <span className="text-ink-3">zuerst Kunde wählen</span>
                    )}
                  </td>
                  {!mine ? <td className="py-2 pl-4">{c.user?.name ?? "–"}</td> : null}
                  <td className="py-2 pr-4 text-right">
                    <StatusButton connection={c} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

/** Im Ticket (Abschnitt Fernwartung): offene Direktverbindungen zum Kunden mit „Zeit übernehmen“. */
export function TicketRemoteConnections({ ticketNumber, canBook, onBookTime }: { ticketNumber: number; canBook: boolean; onBookTime: (preset: BookingPreset) => void }) {
  const list = useTicketRemoteConnections(ticketNumber);
  const update = useUpdateRemoteConnection();
  const rows = list.data?.connections ?? [];
  if (rows.length === 0) return null;
  return (
    <div className="mt-2.5" data-testid="ticket-remote-connections">
      <p className="mb-1 text-[12px] font-medium text-ink-2">Direktverbindungen zum Kunden</p>
      <ul className="space-y-1.5" aria-label="Direktverbindungen zum Kunden">
        {rows.map((c) => (
          <li key={c.id} className={cn("rounded-md border bg-canvas px-2.5 py-1.5 text-[12px]", c.suggestedHere && c.status === "OPEN" ? "border-accent/50" : "border-line")}>
            <span className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span className="font-medium">{target(c)}</span>
              <span className="tnum text-ink-2">
                {formatDateTime(c.startedAt)} · {formatMinutes(c.minutes)}
              </span>
            </span>
            <span className="block text-ink-3">
              {c.user?.name ?? "Mitarbeiter unbekannt"}
              {c.suggestedHere && c.status === "OPEN" ? " · passt zu diesem Ticket" : ""}
            </span>
            {c.notes ? <span className="block whitespace-pre-line text-ink-2">„{c.notes}“</span> : null}
            {c.status === "BOOKED" ? (
              <span className="mt-1 block font-medium text-ok">Gebucht{c.bookedTicketNumber && c.bookedTicketNumber !== ticketNumber ? ` auf #${c.bookedTicketNumber}` : ""}</span>
            ) : canBook ? (
              <span className="mt-1 flex flex-wrap gap-1.5">
                <Button
                  size="sm"
                  onClick={() =>
                    onBookTime({
                      minutes: c.minutes,
                      workDate: localDayKey(new Date(c.startedAt)),
                      description: c.description,
                      hint: `Direktverbindung laut TeamViewer: ${formatMinutes(c.minutes)}`,
                      remoteConnectionId: c.id,
                    })
                  }
                >
                  <Clock /> Zeit übernehmen
                </Button>
                <Button size="sm" variant="ghost" disabled={update.isPending} onClick={() => update.mutate({ id: c.id, status: "IGNORED" }, { onSuccess: () => toast.success("Verbindung verworfen"), onError: showError })}>
                  <EyeOff /> Ignorieren
                </Button>
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      <Link href="/time?tab=remote" className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "mt-1 -ml-1.5 h-6 px-1.5 text-[12px]")}>
        Alle Fernwartungen ohne Buchung
      </Link>
    </div>
  );
}
