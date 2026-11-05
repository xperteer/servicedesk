"use client";

import Link from "next/link";
import { PriorityMark } from "@/components/common/badges";
import { BarList, FlowChart, Legend, SplitBar } from "@/components/reports/charts";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import type { DashboardDto, DashboardTicketDto } from "@/lib/client/dashboard";
import type { ReportDto } from "@/lib/client/reports";
import { formatDateTime, formatRelative } from "@/lib/format";
import { ACTIVE_STATUSES, PRIORITY_ORDER, SATISFACTION_EMOJI, SATISFACTION_LABEL } from "@/lib/labels";
import { cn } from "@/lib/utils";

/**
 * Bereiche der Startseite nach dem Vorbild von Freshdesk und Zendesk: Heute und 7-Tage-Trend, offene Tickets nach
 * Priorität, Zufriedenheit, Fälligkeiten, eigene Wiedervorlagen und neue Kundenantworten. Zahlen führen, wo es einen
 * passenden Listenfilter gibt, direkt in die Ticketliste.
 */

const ACTIVE = ACTIVE_STATUSES.join(",");

export function Panel({ title, description, action, children, className }: { title: string; description?: string; action?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("flex min-w-0 flex-col rounded-lg border border-line bg-surface", className)} aria-label={title}>
      <header className="flex items-baseline justify-between gap-2 px-4 pt-3.5 pb-2">
        <div className="min-w-0">
          <h2 className="text-[14px] font-semibold">{title}</h2>
          {description ? <p className="text-[12px] text-ink-3">{description}</p> : null}
        </div>
        {action}
      </header>
      <div className="min-w-0 flex-1 px-4 pb-4">{children}</div>
    </section>
  );
}

export function TrendPanel({ data }: { data: DashboardDto }) {
  const todayFrom = encodeURIComponent(data.today.start);
  return (
    <Panel title="Heute" description="Eingang und Lösungen, letzte 7 Tage" className="lg:col-span-2">
      <div className="mb-3 flex flex-wrap gap-6">
        <Link href={`/tickets?createdFrom=${todayFrom}`} className="group">
          <span className="block text-[12px] text-ink-2 group-hover:text-ink">Neu heute</span>
          <span className="tnum text-[24px] leading-tight font-semibold">{data.today.created}</span>
        </Link>
        <Link href={`/tickets?solvedFrom=${todayFrom}`} className="group">
          <span className="block text-[12px] text-ink-2 group-hover:text-ink">Gelöst heute</span>
          <span className="tnum text-[24px] leading-tight font-semibold">{data.today.solved}</span>
        </Link>
        <div className="ml-auto self-end">
          <Legend items={[{ label: "Neu", color: "var(--chart-1)" }, { label: "Gelöst", color: "var(--chart-2)" }]} />
        </div>
      </div>
      <FlowChart series={data.trend as ReportDto["series"]} />
    </Panel>
  );
}

export function PriorityPanel({ data }: { data: DashboardDto }) {
  const rows = [...PRIORITY_ORDER].reverse().map((p) => ({
    key: p,
    label: <PriorityMark priority={p} />,
    value: data.byPriority[p] ?? 0,
    href: `/tickets?status=${ACTIVE}&priority=${p}`,
  }));
  const total = rows.reduce((a, r) => a + r.value, 0);
  return (
    <Panel title="Offen nach Priorität" description={`${total} offene Tickets`}>
      <BarList rows={rows} valueLabel="Tickets" />
    </Panel>
  );
}

export function SatisfactionPanel({ data }: { data: DashboardDto }) {
  const s = data.satisfaction;
  if (!s) return null;
  const parts = [
    { key: "SATISFIED" as const, value: s.satisfied, color: "var(--ok)" },
    { key: "NEUTRAL" as const, value: s.neutral, color: "var(--ink-3)" },
    { key: "UNSATISFIED" as const, value: s.unsatisfied, color: "var(--danger)" },
  ];
  return (
    <Panel title="Kundenzufriedenheit" description="Bewertungen der letzten 30 Tage" action={<Link href="/reports" className="text-[12px] text-accent hover:underline">Auswertung</Link>}>
      {s.total === 0 ? (
        <p className="py-4 text-[13px] text-ink-3">Noch keine Bewertungen in den letzten 30 Tagen.</p>
      ) : (
        <>
          <p className="mb-2">
            <span className="tnum text-[24px] leading-tight font-semibold">{s.score}%</span>
            <span className="ml-1.5 text-[12px] text-ink-2">zufrieden · {s.total} Bewertungen</span>
          </p>
          <SplitBar className="h-2.5" parts={parts.map((p) => ({ label: p.key, value: p.value, color: p.color }))} />
          <ul className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-2">
            {parts.map((p) => (
              <li key={p.key}>
                <span aria-hidden>{SATISFACTION_EMOJI[p.key]}</span> {SATISFACTION_LABEL[p.key]} <span className="tnum font-medium text-ink">{p.value}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Panel>
  );
}

/** Gelöste Tickets der letzten 30 Tage nach Lösungsart (nur mit dem Recht für Auswertungen). */
export function ResolutionPanel({ data }: { data: DashboardDto }) {
  const r = data.resolutions;
  if (!r) return null;
  const rows = r.items.slice(0, 6).map((i) => ({ key: i.id, label: i.name, value: i.count }));
  const share = r.total > 0 ? Math.round(((r.total - r.withoutCode) / r.total) * 100) : null;
  return (
    <Panel title="Lösungsarten" description={r.total ? `${r.total} gelöst in 30 Tagen · ${share}% mit Lösungsart` : "letzte 30 Tage"}>
      {r.total === 0 ? <p className="py-4 text-[13px] text-ink-3">In den letzten 30 Tagen wurde nichts gelöst.</p> : rows.length === 0 ? <p className="py-4 text-[13px] text-ink-3">Noch keine Lösungsart erfasst.</p> : <BarList rows={rows} valueLabel="Tickets" />}
    </Panel>
  );
}

type ListKind = "due" | "followUp" | "reply";

function TicketMiniRow({ t, kind, now }: { t: DashboardTicketDto; kind: ListKind; now: number }) {
  const overdue = kind === "due" && t.dueAt !== null && new Date(t.dueAt).getTime() < now;
  const when =
    kind === "due" ? (t.dueAt ? (overdue ? `überfällig seit ${formatRelative(t.dueAt).replace(/^vor /, "")}` : `fällig ${formatDateTime(t.dueAt)}`) : "")
    : kind === "followUp" ? (t.followUpAt ? `Wiedervorlage ${formatRelative(t.followUpAt)}` : "")
    : t.lastCustomerMessageAt ? `Kunde schrieb ${formatRelative(t.lastCustomerMessageAt)}` : "";
  return (
    <Link href={`/tickets/${t.number}`} className="flex items-center gap-3 rounded-md px-2 py-2 hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent">
      <PriorityMark priority={t.priority} withLabel={false} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium">
          <span className="tnum mr-1.5 font-normal text-ink-3">#{t.number}</span>
          {t.subject}
        </span>
        <span className="block truncate text-[12px] text-ink-3">
          {t.organization.name}
          {kind === "followUp" && t.followUpNote ? ` · ${t.followUpNote}` : ""}
          {kind === "due" && t.assignee ? ` · ${t.assignee.name}` : ""}
        </span>
      </span>
      <span className={cn("hidden shrink-0 text-right text-[12px] sm:block", overdue ? "font-medium text-danger" : "text-ink-3")}>{when}</span>
    </Link>
  );
}

export function TicketListPanel({ title, description, items, kind, empty, now }: { title: string; description?: string; items: DashboardTicketDto[]; kind: ListKind; empty: string; now: number }) {
  return (
    <Panel title={title} description={description}>
      {items.length === 0 ? (
        <p className="py-3 text-[13px] text-ink-3">{empty}</p>
      ) : (
        <ul className="-mx-2" data-testid={`home-${kind}`}>
          {items.map((t) => (
            <li key={t.id}>
              <TicketMiniRow t={t} kind={kind} now={now} />
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

export function DashboardSkeleton() {
  return (
    <div className="grid gap-4 lg:grid-cols-4">
      <Skeleton className="h-[330px] lg:col-span-2" />
      <Skeleton className="h-[330px]" />
      <Skeleton className="h-[330px]" />
    </div>
  );
}

export function DashboardError({ error }: { error: unknown }) {
  return <ErrorNote error={error} />;
}
