"use client";

import { Activity, CirclePause, ExternalLink, RefreshCw, Server, TriangleAlert, Wrench } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import * as React from "react";
import { OrgLogo } from "@/components/common/org-logo";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorNote, Skeleton, Spinner } from "@/components/ui/misc";
import { Dialog, DialogContent } from "@/components/ui/overlays";
import type { MonitorState } from "@/generated/prisma/enums";
import { useMonitorCheck, useMonitoringOverview, type MonitorCheckDto, type MonitorOrgDto } from "@/lib/client/monitoring";
import { useMeta } from "@/lib/client/queries";
import { formatDateTime, formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import { CHECK_TYPE_LABEL } from "@/modules/monitoring/schemas";
import type { OrganizationHealth } from "@/modules/monitoring/state";

// ───────────────────────────── Bausteine ─────────────────────────────

export const MONITOR_STATE_LABEL: Record<MonitorState, string> = { UP: "In Ordnung", DOWN: "Störung", UNKNOWN: "Unbekannt", PAUSED: "Pausiert" };

const STATE_DOT: Record<MonitorState, string> = { UP: "bg-ok", DOWN: "bg-danger", UNKNOWN: "bg-ink-3", PAUSED: "bg-line-strong" };
const STATE_TEXT: Record<MonitorState, string> = { UP: "text-ok", DOWN: "text-danger font-medium", UNKNOWN: "text-ink-2", PAUSED: "text-ink-3" };

export function MonitorStateBadge({ state, className }: { state: MonitorState; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap", STATE_TEXT[state], className)} data-state={state}>
      {state === "PAUSED" ? <CirclePause className="size-3.5" aria-hidden /> : <span className={cn("size-2 shrink-0 rounded-full", STATE_DOT[state], state === "DOWN" && "ring-3 ring-danger/20")} aria-hidden />}
      {MONITOR_STATE_LABEL[state]}
    </span>
  );
}

const HEALTH: Record<OrganizationHealth, { label: string; tile: string; dot: string }> = {
  down: { label: "Störung", tile: "border-danger/50 bg-danger-soft/60", dot: "bg-danger" },
  unknown: { label: "Unbekannt", tile: "border-line", dot: "bg-ink-3" },
  ok: { label: "In Ordnung", tile: "border-line", dot: "bg-ok" },
  paused: { label: "Pausiert", tile: "border-line", dot: "bg-line-strong" },
  empty: { label: "Keine Prüfungen", tile: "border-line", dot: "bg-line-strong" },
};

const percent = (value: number | null) => (value === null ? "–" : `${value.toLocaleString("de-DE", { maximumFractionDigits: 2 })} %`);
const latency = (ms: number | null) => (ms === null ? "–" : ms >= 1000 ? `${(ms / 1000).toLocaleString("de-DE", { maximumFractionDigits: 1 })} s` : `${ms} ms`);

function Availability({ value }: { value: number | null }) {
  return <span className={cn("tnum", value === null ? "text-ink-3" : value < 99 ? "text-danger" : value < 99.9 ? "text-warn" : "text-ink-2")}>{percent(value)}</span>;
}

function agentLine(org: MonitorOrgDto): string {
  const offline = org.agents.filter((a) => a.status === "offline").length;
  const never = org.agents.filter((a) => a.status === "never").length;
  const parts = [`${org.agents.length} ${org.agents.length === 1 ? "Agent" : "Agenten"}`];
  if (offline) parts.push(`${offline} offline`);
  if (never) parts.push(`${never} noch nicht gemeldet`);
  return parts.join(" · ");
}

/** Kachel je Kunde: Logo, Gesamtzustand (Farbe), Zähler. */
function CustomerTile({ org, onSelect }: { org: MonitorOrgDto; onSelect: () => void }) {
  const h = HEALTH[org.health];
  const active = org.counts.up + org.counts.down + org.counts.unknown;
  return (
    <button
      type="button"
      onClick={onSelect}
      data-testid="monitor-tile"
      data-health={org.health}
      aria-label={`${org.name}: ${h.label}`}
      className={cn("group flex min-w-0 flex-col gap-2.5 rounded-lg border bg-surface p-3 text-left transition-colors hover:border-line-strong focus-visible:outline-2 focus-visible:outline-accent", h.tile)}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <OrgLogo name={org.name} logoUrl={org.logoUrl} size={34} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold">{org.name}</p>
          <p className="truncate text-[12px] text-ink-3">{agentLine(org)}</p>
        </div>
        <span className={cn("size-3 shrink-0 rounded-full", h.dot, org.health === "down" && "animate-pulse")} aria-hidden />
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
        <span className={cn("font-medium", org.health === "down" ? "text-danger" : org.health === "ok" ? "text-ok" : "text-ink-2")}>{h.label}</span>
        <span className="tnum text-ink-2">
          {org.counts.up}/{active} in Ordnung
        </span>
        {org.counts.down ? <span className="tnum text-danger">{org.counts.down} gestört</span> : null}
        {org.counts.unknown ? <span className="tnum text-ink-3">{org.counts.unknown} unbekannt</span> : null}
        {org.inMaintenance ? (
          <span className="inline-flex items-center gap-1 text-warn">
            <Wrench className="size-3" aria-hidden /> Wartung
          </span>
        ) : null}
      </div>
    </button>
  );
}

function CheckRow({ check, onOpen, showAgent }: { check: MonitorCheckDto; onOpen: (id: string) => void; showAgent: boolean }) {
  return (
    <tr className={cn("border-b border-line align-top last:border-b-0", check.state === "DOWN" && "bg-danger-soft/40")} data-testid="monitor-check" data-state={check.state}>
      <td className="py-2 pl-4">
        <MonitorStateBadge state={check.state} />
        {check.inMaintenance ? <span className="mt-0.5 block text-[11px] text-warn">Wartungsfenster</span> : null}
      </td>
      <td className="max-w-0 py-2">
        <button type="button" onClick={() => onOpen(check.id)} className="block max-w-full truncate text-left font-medium hover:text-accent hover:underline">
          {check.name}
        </button>
        <span className="block truncate text-[12px] text-ink-3" title={check.target}>
          {CHECK_TYPE_LABEL[check.type]} · {check.target}
          {showAgent ? ` · ${check.agent.name}` : ""}
        </span>
        {check.state !== "UP" && check.lastMessage ? <span className="block truncate text-[12px] text-ink-2" title={check.lastMessage}>{check.lastMessage}</span> : null}
        {check.lastWarning ? (
          <span className="flex items-center gap-1 text-[12px] text-warn" title={check.lastWarning}>
            <TriangleAlert className="size-3 shrink-0" aria-hidden /> <span className="truncate">{check.lastWarning}</span>
          </span>
        ) : null}
      </td>
      <td className="hidden py-2 whitespace-nowrap text-ink-2 sm:table-cell" title={formatDateTime(check.stateSince)}>
        {formatRelative(check.stateSince)}
      </td>
      <td className="tnum hidden py-2 text-right whitespace-nowrap text-ink-2 md:table-cell">{check.state === "UP" ? latency(check.lastLatencyMs) : "–"}</td>
      <td className="hidden py-2 text-right md:table-cell">
        <Availability value={check.availability7} />
      </td>
      <td className="hidden py-2 text-right lg:table-cell">
        <Availability value={check.availability30} />
      </td>
      <td className="py-2 pr-4 text-right whitespace-nowrap">
        {check.incident?.ticketNumber ? (
          <Link href={`/tickets/${check.incident.ticketNumber}`} className="tnum text-[12px] font-medium text-accent hover:underline">
            #{check.incident.ticketNumber}
          </Link>
        ) : null}
      </td>
    </tr>
  );
}

function CheckTable({ checks, onOpen, showAgent = true }: { checks: MonitorCheckDto[]; onOpen: (id: string) => void; showAgent?: boolean }) {
  return (
    <table className="w-full table-fixed border-collapse text-left">
      <thead>
        <tr className="h-8 border-b border-line text-[12px] text-ink-3">
          <th className="w-28 pl-4 font-medium">Zustand</th>
          <th className="font-medium">Prüfung</th>
          <th className="hidden w-28 font-medium sm:table-cell">Seit</th>
          <th className="hidden w-24 text-right font-medium md:table-cell">Antwortzeit</th>
          <th className="hidden w-20 text-right font-medium md:table-cell" title="Verfügbarkeit der letzten 7 Tage">
            7 Tage
          </th>
          <th className="hidden w-20 text-right font-medium lg:table-cell" title="Verfügbarkeit der letzten 30 Tage">
            30 Tage
          </th>
          <th className="w-16 pr-4 text-right font-medium">Ticket</th>
        </tr>
      </thead>
      <tbody>
        {checks.map((c) => (
          <CheckRow key={c.id} check={c} onOpen={onOpen} showAgent={showAgent} />
        ))}
      </tbody>
    </table>
  );
}

// ───────────────────────────── Detail einer Prüfung ─────────────────────────────

const RESULT_TEXT = { OK: "OK", FAIL: "Fehler", UNKNOWN: "Unbekannt" } as const;

function CheckDetailDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const detail = useMonitorCheck(id);
  const d = detail.data;
  return (
    <Dialog open={Boolean(id)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent title={d ? d.name : "Prüfung"} description={d ? `${d.organization.name} · ${CHECK_TYPE_LABEL[d.type]} · ${d.target}` : undefined} wide>
        <ErrorNote error={detail.error} />
        {!d ? (
          <Skeleton className="h-40" />
        ) : (
          <div className="space-y-4">
            <dl className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-4">
              <div>
                <dt className="text-[12px] text-ink-3">Zustand</dt>
                <dd>
                  <MonitorStateBadge state={d.state} />
                </dd>
              </div>
              <div>
                <dt className="text-[12px] text-ink-3">Seit</dt>
                <dd>{formatDateTime(d.stateSince)}</dd>
              </div>
              <div>
                <dt className="text-[12px] text-ink-3">Agent</dt>
                <dd className="truncate">
                  {d.agent.name}
                  <span className="text-ink-3"> · {d.agent.status === "online" ? "online" : d.agent.status === "offline" ? "offline" : d.agent.status === "disabled" ? "gesperrt" : "noch nicht gemeldet"}</span>
                </dd>
              </div>
              <div>
                <dt className="text-[12px] text-ink-3">Intervall</dt>
                <dd>{d.intervalSeconds} s</dd>
              </div>
            </dl>
            {d.lastMessage ? <p className="rounded-md bg-surface-2 px-3 py-2 text-[12px] text-ink-2">Letzte Meldung: {d.lastMessage}</p> : null}
            {d.lastWarning ? <p className="rounded-md bg-warn-soft px-3 py-2 text-[12px] text-warn">{d.lastWarning}</p> : null}

            <section>
              <h3 className="mb-1.5 text-[12px] font-semibold text-ink-2">Tagesverfügbarkeit (30 Tage)</h3>
              {d.daily.length ? (
                <div className="flex h-10 items-end gap-0.5" role="img" aria-label="Verfügbarkeit je Tag">
                  {d.daily.map((day) => (
                    <span
                      key={day.day}
                      title={`${day.day}: ${percent(day.availability)} (${day.okCount} OK, ${day.failCount} Fehler)`}
                      className={cn("min-w-1 flex-1 rounded-sm", day.availability === null ? "bg-line" : day.availability < 99 ? "bg-danger" : day.availability < 99.9 ? "bg-warn" : "bg-ok")}
                      style={{ height: `${Math.max(15, day.availability ?? 15)}%` }}
                    />
                  ))}
                </div>
              ) : (
                <p className="text-ink-3">Noch keine Ergebnisse.</p>
              )}
            </section>

            <section>
              <h3 className="mb-1.5 text-[12px] font-semibold text-ink-2">Ausfälle</h3>
              {d.incidents.length ? (
                <ul className="divide-y divide-line rounded-md border border-line">
                  {d.incidents.map((i) => (
                    <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-1.5 text-[12px]">
                      <span className="tnum">{formatDateTime(i.startedAt)}</span>
                      <span className="text-ink-3">{i.endedAt ? `bis ${formatDateTime(i.endedAt)}` : "dauert an"}</span>
                      {!i.notified ? <span className="text-ink-3">(ohne Ticket – Wartungsfenster)</span> : null}
                      {i.ticketNumber ? (
                        <Link href={`/tickets/${i.ticketNumber}`} className="ml-auto font-medium text-accent hover:underline">
                          #{i.ticketNumber}
                        </Link>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-ink-3">Keine Ausfälle erfasst.</p>
              )}
            </section>

            <section>
              <h3 className="mb-1.5 text-[12px] font-semibold text-ink-2">Ergebnisse der letzten 24 Stunden</h3>
              <div className="scroll-thin max-h-56 overflow-y-auto rounded-md border border-line">
                <table className="w-full border-collapse text-left text-[12px]">
                  <tbody>
                    {d.results.map((r, index) => (
                      <tr key={`${r.at}-${index}`} className="border-b border-line last:border-b-0">
                        <td className="tnum w-36 py-1 pl-3 text-ink-2">{formatDateTime(r.at)}</td>
                        <td className={cn("w-20 py-1", r.status === "OK" ? "text-ok" : r.status === "FAIL" ? "text-danger" : "text-ink-3")}>{RESULT_TEXT[r.status]}</td>
                        <td className="tnum w-20 py-1 text-ink-2">{latency(r.latencyMs)}</td>
                        <td className="truncate py-1 pr-3 text-ink-2">{r.message ?? ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {d.results.length === 0 ? <p className="px-3 py-3 text-ink-3">Keine Ergebnisse in den letzten 24 Stunden.</p> : null}
              </div>
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ───────────────────────────── Bildschirm ─────────────────────────────

function useCheckParam() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const open = params.get("check");
  const set = React.useCallback(
    (id: string | null) => {
      const next = new URLSearchParams(params.toString());
      if (id) next.set("check", id);
      else next.delete("check");
      const qs = next.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [params, router, pathname],
  );
  return [open, set] as const;
}

export function MonitoringScreen() {
  const meta = useMeta();
  const [problems, setProblems] = React.useState(false);
  const overview = useMonitoringOverview({ problems });
  const [openCheck, setOpenCheck] = useCheckParam();
  const data = overview.data;
  const isAdmin = meta.data?.me.permissions.includes("monitoring.manage") ?? false;
  const sectionRefs = React.useRef(new Map<string, HTMLElement>());

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line bg-surface px-4 py-2">
        <h1 className="text-[15px] font-semibold">Monitoring</h1>
        {data ? (
          <div className="flex flex-wrap items-center gap-x-3 text-[12px]" aria-label="Zusammenfassung">
            <span className={cn("tnum", data.totals.down ? "font-medium text-danger" : "text-ink-3")}>{data.totals.down} gestört</span>
            {data.totals.agentsOffline ? <span className="tnum font-medium text-danger">{data.totals.agentsOffline === 1 ? "1 Agent offline" : `${data.totals.agentsOffline} Agenten offline`}</span> : null}
            <span className="tnum text-ink-3">{data.totals.unknown} unbekannt</span>
            <span className="tnum text-ink-3">{data.totals.up} in Ordnung</span>
          </div>
        ) : null}
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            aria-pressed={problems}
            onClick={() => setProblems((p) => !p)}
            className={cn("h-7 rounded-md border px-2.5 text-[12px] font-medium transition-colors", problems ? "border-danger/40 bg-danger-soft text-danger" : "border-line text-ink-2 hover:bg-surface-2")}
          >
            Nur Störungen
          </button>
          <span className="hidden text-[12px] text-ink-3 sm:inline" title="Die Ansicht aktualisiert sich alle 30 Sekunden.">
            {overview.dataUpdatedAt ? `Stand ${formatRelative(new Date(overview.dataUpdatedAt))}` : ""}
          </span>
          <Button variant="ghost" size="icon-sm" onClick={() => void overview.refetch()} aria-label="Jetzt aktualisieren" disabled={overview.isFetching}>
            {overview.isFetching ? <Spinner /> : <RefreshCw />}
          </Button>
        </div>
      </div>

      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-6xl space-y-5 px-4 py-4 sm:px-5">
          <ErrorNote error={overview.error} />
          {overview.isLoading ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <Skeleton className="h-24" />
              <Skeleton className="h-24" />
              <Skeleton className="h-24" />
            </div>
          ) : null}
          {data && data.totals.organizations === 0 ? (
            <EmptyState
              icon={<Activity />}
              title="Noch keine Agenten eingerichtet"
              hint="Ein kleiner Agent im Netz des Kunden prüft Server, Dienste und Webanwendungen und meldet sich hier. Agenten und Prüfungen richten Administratoren unter „Verwaltung“ → „Monitoring“ ein."
              action={isAdmin ? <Button asChildLink href="/admin?tab=monitoring">Zur Verwaltung</Button> : undefined}
            />
          ) : null}
          {data && data.totals.organizations > 0 && data.organizations.length === 0 ? (
            <EmptyState icon={<Activity />} title="Keine Störungen" hint="Alle Prüfungen sind in Ordnung oder pausiert." />
          ) : null}

          {data?.organizations.length ? (
            <section aria-label="Kunden" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {data.organizations.map((org) => (
                <CustomerTile key={org.id} org={org} onSelect={() => sectionRefs.current.get(org.id)?.scrollIntoView({ behavior: "smooth", block: "start" })} />
              ))}
            </section>
          ) : null}

          {data?.organizations.map((org) => (
            <section
              key={org.id}
              ref={(el) => {
                if (el) sectionRefs.current.set(org.id, el);
                else sectionRefs.current.delete(org.id);
              }}
              aria-label={`Prüfungen ${org.name}`}
              className="scroll-mt-4 rounded-lg border border-line bg-surface"
            >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-2.5">
                <OrgLogo name={org.name} logoUrl={org.logoUrl} size={22} />
                <Link href={`/customers/${org.id}`} className="font-semibold hover:text-accent hover:underline">
                  {org.name}
                </Link>
                <div className="flex flex-wrap items-center gap-x-3 text-[12px] text-ink-3">
                  {org.agents.map((a) => (
                    <span key={a.id} className={cn("inline-flex items-center gap-1", a.status === "offline" && "font-medium text-danger")} title={a.lastSeenAt ? `Zuletzt gemeldet ${formatDateTime(a.lastSeenAt)}` : "Noch nicht gemeldet"}>
                      <Server className="size-3" aria-hidden />
                      {a.name}
                      {a.status === "offline" ? ` – offline seit ${formatRelative(a.offlineSince)}` : a.status === "never" ? " – noch nicht gemeldet" : a.status === "disabled" ? " – gesperrt" : ""}
                    </span>
                  ))}
                </div>
              </div>
              {org.maintenance.filter((w) => w.active).map((w) => (
                <p key={w.id} className="flex items-center gap-1.5 border-b border-line bg-warn-soft px-4 py-1.5 text-[12px] text-warn">
                  <Wrench className="size-3.5" aria-hidden /> Wartungsfenster bis {formatDateTime(w.endsAt)}
                  {w.reason ? ` – ${w.reason}` : ""}: keine Tickets und Benachrichtigungen
                  {w.checkId ? " für eine Prüfung" : ""}.
                </p>
              ))}
              {org.checks.length ? <CheckTable checks={org.checks} onOpen={setOpenCheck} /> : <p className="px-4 py-4 text-ink-3">{problems ? "Keine gestörten Prüfungen." : "Noch keine Prüfungen eingerichtet."}</p>}
            </section>
          ))}
        </div>
      </div>
      <CheckDetailDialog id={openCheck} onClose={() => setOpenCheck(null)} />
    </div>
  );
}

/** Abschnitt „Monitoring“ auf der Kundenseite: Zustand der Prüfungen dieses Kunden (ohne Agenten nichts). */
export function CustomerMonitoringSection({ organizationId, renderSection }: { organizationId: string; renderSection: (props: { title: string; action: React.ReactNode; children: React.ReactNode }) => React.ReactNode }) {
  const overview = useMonitoringOverview({ organizationId });
  const [openCheck, setOpenCheck] = React.useState<string | null>(null);
  const org = overview.data?.organizations[0];
  if (!org) return null;
  const h = HEALTH[org.health];
  return (
    <>
      {renderSection({
        title: "Monitoring",
        action: (
          <span className="flex items-center gap-3">
            <span className={cn("inline-flex items-center gap-1.5 text-[12px] font-medium", org.health === "down" ? "text-danger" : org.health === "ok" ? "text-ok" : "text-ink-2")} data-testid="customer-monitoring-health" data-health={org.health}>
              <span className={cn("size-2 rounded-full", h.dot)} aria-hidden /> {h.label}
            </span>
            <Link href="/monitoring" className="inline-flex items-center gap-1 text-[12px] font-medium text-accent hover:underline">
              Übersicht <ExternalLink className="size-3" aria-hidden />
            </Link>
          </span>
        ),
        children: (
          <>
            {org.agentsOffline ? <p className="border-b border-line bg-danger-soft px-4 py-1.5 text-[12px] text-danger">{org.agentsOffline === 1 ? "Ein Agent meldet sich nicht mehr." : `${org.agentsOffline} Agenten melden sich nicht mehr.`}</p> : null}
            {org.checks.length ? <CheckTable checks={org.checks} onOpen={setOpenCheck} /> : <p className="px-4 py-4 text-ink-3">Noch keine Prüfungen eingerichtet.</p>}
          </>
        ),
      })}
      <CheckDetailDialog id={openCheck} onClose={() => setOpenCheck(null)} />
    </>
  );
}
