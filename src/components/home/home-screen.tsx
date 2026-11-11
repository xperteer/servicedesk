"use client";

import Link from "next/link";
import * as React from "react";
import { StatusBadge } from "@/components/common/badges";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import { useDashboard } from "@/lib/client/dashboard";
import { DashboardError, DashboardSkeleton, PriorityPanel, ResolutionPanel, SatisfactionPanel, TicketListPanel, TrendPanel } from "./dashboard-panels";
import { useMeta, useTickets, useViews, type TicketListItemDto, type ViewDto } from "@/lib/client/queries";
import { formatRelative } from "@/lib/format";
import { ACTIVE_STATUSES } from "@/lib/labels";
import { cn } from "@/lib/utils";

/**
 * Startseite: Kennzahlen aus den Standardansichten, zuletzt bearbeitete Tickets und alle Ticketlisten. Jede Zahl ist ein
 * Link in die Liste mit genau diesem Filter – dieselbe Zahl wie dort.
 */

/** Kennzahlen in dieser Reihenfolge; fehlt eine Ansicht (z. B. keine Berechtigung), entfällt die Kachel. */
const KPIS: { systemKey: string; label: string; tone?: "warn" | "danger" }[] = [
  { systemKey: "my_unsolved", label: "Meine offenen Tickets" },
  { systemKey: "unassigned", label: "Nicht zugewiesen" },
  { systemKey: "sla_at_risk", label: "SLA gefährdet", tone: "warn" },
  { systemKey: "sla_breached", label: "SLA verletzt", tone: "danger" },
  { systemKey: "pending", label: "Wartet auf Kunde" },
];

export function HomeScreen() {
  const me = useMeta().data?.me;
  const views = useViews();
  const dashboard = useDashboard();
  const [now] = React.useState(() => Date.now());
  const recent = useTickets({ filter: { status: ACTIVE_STATUSES }, sort: "updatedAt", dir: "desc", page: 1, pageSize: 8 });

  const byKey = new Map((views.data ?? []).filter((v) => v.systemKey).map((v) => [v.systemKey as string, v]));
  const kpis = KPIS.flatMap((k) => {
    const view = byKey.get(k.systemKey);
    return view ? [{ ...k, view }] : [];
  });
  const firstName = me?.name?.split(" ")[0];
  const mine = byKey.get("my_unsolved")?.count;
  const atRisk = (byKey.get("sla_at_risk")?.count ?? 0) + (byKey.get("sla_breached")?.count ?? 0);
  const summary =
    mine === undefined
      ? null
      : `${mine === 1 ? "Ein offenes Ticket" : `${mine} offene Tickets`} bei Ihnen${atRisk > 0 ? `, ${atRisk} mit Fristrisiko` : ""}.`;

  const userViews = (views.data ?? []).filter((v) => !v.isSystem);
  const sharedViews = userViews.filter((v) => v.shared);
  const personalViews = userViews.filter((v) => !v.shared);

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 p-4 sm:p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[22px] font-semibold tracking-tight">{firstName ? `Willkommen, ${firstName}` : "Willkommen"}</h1>
          {summary ? <p className="mt-0.5 text-[13px] text-ink-2">{summary}</p> : null}
        </div>
        <Link href="/tickets" className="inline-flex h-8 items-center rounded-md border border-line px-3 text-[13px] font-medium hover:bg-surface-2">
          Alle Tickets
        </Link>
      </header>

      <section aria-label="Kennzahlen">
        {views.isLoading ? (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            {Array.from({ length: 5 }, (_, i) => (
              <Skeleton key={i} className="h-[88px]" />
            ))}
          </div>
        ) : views.error ? (
          <ErrorNote error={views.error} />
        ) : (
          <ul className="grid grid-cols-2 gap-3 md:grid-cols-5" data-testid="home-kpis">
            {kpis.map((k) => (
              <li key={k.systemKey}>
                <KpiCard label={k.label} view={k.view} tone={k.tone} />
              </li>
            ))}
          </ul>
        )}
      </section>

      {dashboard.isLoading ? (
        <DashboardSkeleton />
      ) : dashboard.error ? (
        <DashboardError error={dashboard.error} />
      ) : dashboard.data ? (
        <>
          <div className="grid gap-4 lg:grid-cols-4" data-testid="home-dashboard">
            <TrendPanel data={dashboard.data} />
            <PriorityPanel data={dashboard.data} />
            <SatisfactionPanel data={dashboard.data} />
          </div>
          <div className={cn("grid gap-4", dashboard.data.resolutions ? "md:grid-cols-2 xl:grid-cols-4" : "lg:grid-cols-3")}>
            <TicketListPanel
              title="Neue Kundenantworten"
              description={dashboard.data.customerReplies.count > 0 ? `${dashboard.data.customerReplies.count} eigene Tickets warten auf Ihre Antwort` : "auf Ihre Tickets"}
              items={dashboard.data.customerReplies.items}
              kind="reply"
              empty="Keine offenen Kundenantworten. Alles beantwortet."
              now={now}
            />
            <TicketListPanel title="Meine Wiedervorlagen" description="bis heute" items={dashboard.data.followUps} kind="followUp" empty="Heute steht keine Wiedervorlage an." now={now} />
            <TicketListPanel
              title="Fällig"
              description={`${dashboard.data.due.overdue} überfällig · ${dashboard.data.due.today} heute fällig`}
              items={dashboard.data.due.items}
              kind="due"
              empty="Nichts überfällig oder heute fällig."
              now={now}
            />
            <ResolutionPanel data={dashboard.data} />
          </div>
        </>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <section aria-labelledby="home-recent" className="min-w-0">
          <div className="mb-2 flex items-baseline justify-between gap-2">
            <h2 id="home-recent" className="text-[15px] font-semibold">
              Zuletzt aktualisiert
            </h2>
            <Link href="/tickets" className="text-[12px] text-accent hover:underline">
              Alle anzeigen
            </Link>
          </div>
          <div className="overflow-hidden rounded-lg border border-line bg-surface">
            {recent.isLoading ? (
              <div className="space-y-px p-3">
                {Array.from({ length: 5 }, (_, i) => (
                  <Skeleton key={i} className="my-1.5 h-10" />
                ))}
              </div>
            ) : recent.error ? (
              <div className="p-3">
                <ErrorNote error={recent.error} />
              </div>
            ) : recent.data && recent.data.items.length > 0 ? (
              <ul className="divide-y divide-line" data-testid="home-recent">
                {recent.data.items.map((t) => (
                  <li key={t.id}>
                    <RecentRow ticket={t} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-4 py-6 text-center text-[13px] text-ink-2">Keine offenen Tickets. Gute Arbeit.</p>
            )}
          </div>
        </section>

        <section aria-labelledby="home-views" className="min-w-0">
          <h2 id="home-views" className="mb-2 text-[15px] font-semibold">
            Ticketlisten
          </h2>
          <div className="rounded-lg border border-line bg-surface">
            {views.isLoading ? (
              <div className="space-y-px p-3">
                {Array.from({ length: 4 }, (_, i) => (
                  <Skeleton key={i} className="my-1.5 h-7" />
                ))}
              </div>
            ) : userViews.length === 0 ? (
              <p className="px-4 py-5 text-[13px] text-ink-2">Noch keine eigenen Listen. Unter Tickets lassen sich Ansichten speichern.</p>
            ) : (
              <>
                <ViewGroup title="Gemeinsam" views={sharedViews} />
                <ViewGroup title="Persönlich" views={personalViews} />
              </>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

function KpiCard({ label, view, tone }: { label: string; view: ViewDto; tone?: "warn" | "danger" }) {
  const hot = tone !== undefined && view.count > 0;
  return (
    <Link
      href={`/tickets?view=${encodeURIComponent(view.id)}`}
      className="group flex h-full flex-col justify-between gap-2 rounded-lg border border-line bg-surface p-3.5 transition-colors hover:border-accent/50 focus-visible:outline-2 focus-visible:outline-accent"
    >
      <span className="text-[12px] text-ink-2 group-hover:text-ink">{label}</span>
      <span className={cn("tnum text-[26px] leading-none font-semibold", hot ? (tone === "danger" ? "text-danger" : "text-warn") : view.count === 0 ? "text-ink-3" : "text-ink")} aria-label={`${label}: ${view.count}`}>
        {view.count}
      </span>
    </Link>
  );
}

function RecentRow({ ticket: t }: { ticket: TicketListItemDto }) {
  return (
    <Link href={`/tickets/${t.number}`} className="flex items-center gap-3 px-3.5 py-2.5 hover:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
      <span className="tnum w-14 shrink-0 text-[12px] text-ink-3">#{t.number}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{t.subject}</span>
        <span className="block truncate text-[12px] text-ink-3">
          {t.organization.name} · {t.assignee ? t.assignee.name : "nicht zugewiesen"}
        </span>
      </span>
      <StatusBadge status={t.status} className="hidden sm:inline-flex" />
      <span className="hidden w-24 shrink-0 text-right text-[12px] text-ink-3 md:block">{formatRelative(t.updatedAt)}</span>
    </Link>
  );
}

function ViewGroup({ title, views }: { title: string; views: ViewDto[] }) {
  if (views.length === 0) return null;
  return (
    <div className="border-b border-line p-2 last:border-b-0">
      <p className="px-2 pt-1 pb-1.5 text-[12px] text-ink-3">{title}</p>
      <ul>
        {views.map((v) => (
          <li key={v.id}>
            <Link href={`/tickets?view=${encodeURIComponent(v.id)}`} className="flex items-center justify-between gap-3 rounded-md px-2 py-1.5 text-[13px] hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent">
              <span className="truncate">{v.name}</span>
              <span className="tnum shrink-0 text-ink-2">{v.count}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
