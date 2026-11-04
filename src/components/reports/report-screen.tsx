"use client";

import { ArrowDownRight, ArrowUpRight, CalendarRange, Download, Gauge, Info, Minus } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import * as React from "react";
import { OrgLogo } from "@/components/common/org-logo";
import { Picker, type PickerOption } from "@/components/common/picker";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import type { TicketChannel } from "@/generated/prisma/enums";
import { useMeta } from "@/lib/client/queries";
import { reportSearch, useReport, type ReportDto, type ReportParams } from "@/lib/client/reports";
import { formatDate, formatDateTime, formatDuration, formatHours, formatPercent } from "@/lib/format";
import { ACTIVE_STATUSES, CHANNEL_LABEL, QUOTA_PERIOD_LABEL, SATISFACTION_EMOJI, SATISFACTION_LABEL } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { BacklogChart, BarList, FlowChart, Heatmap, Legend, SplitBar } from "./charts";

// ───────────────────────────── Zustand in der Adresszeile ─────────────────────────────

const PERIODS: { value: string; label: string; short: string }[] = [
  { value: "7d", label: "7 Tage", short: "7 T" },
  { value: "30d", label: "30 Tage", short: "30 T" },
  { value: "90d", label: "90 Tage", short: "90 T" },
  { value: "month", label: "Monat", short: "Monat" },
  { value: "quarter", label: "Quartal", short: "Quartal" },
  { value: "year", label: "Jahr", short: "Jahr" },
  { value: "custom", label: "Frei", short: "Frei" },
];

const list = (v: string | null) => (v ? v.split(",").filter(Boolean) : undefined);

function readParams(sp: URLSearchParams): ReportParams {
  const period = PERIODS.some((p) => p.value === sp.get("period")) ? sp.get("period")! : "30d";
  return { period, from: sp.get("from") ?? undefined, to: sp.get("to") ?? undefined, organizationId: list(sp.get("organizationId")), assignee: list(sp.get("assignee")), categoryId: list(sp.get("categoryId")), channel: list(sp.get("channel")) };
}

// ───────────────────────────── Drill-down ─────────────────────────────

/** Link zur Ticketliste mit passendem Filter (Zeitraum, Kunde, Bearbeiter, Kategorie, Kanal der Auswertung). */
function ticketsHref(report: ReportDto, params: ReportParams, extra: Record<string, string>, range: "created" | "solved" | "none" = "created"): string {
  const sp = new URLSearchParams();
  const lastMs = new Date(new Date(report.period.to).getTime() - 1).toISOString();
  if (range === "created") {
    sp.set("createdFrom", report.period.from);
    sp.set("createdTo", lastMs);
  } else if (range === "solved") {
    sp.set("solvedFrom", report.period.from);
    sp.set("solvedTo", lastMs);
  }
  if (params.organizationId?.length) sp.set("organizationId", params.organizationId.join(","));
  if (params.assignee?.length) sp.set("assignee", params.assignee.join(","));
  if (params.categoryId?.length) sp.set("categoryId", params.categoryId.join(","));
  if (params.channel?.length) sp.set("channel", params.channel.join(","));
  for (const [k, v] of Object.entries(extra)) sp.set(k, v);
  return `/tickets?${sp.toString()}`;
}

// ───────────────────────────── Bausteine ─────────────────────────────

function Card({ title, description, action, children, className, id }: { title: string; description?: string; action?: React.ReactNode; children: React.ReactNode; className?: string; id?: string }) {
  const headingId = React.useId();
  return (
    <section aria-labelledby={headingId} id={id} className={cn("min-w-0 rounded-xl border border-line bg-surface", className)}>
      <header className="flex items-start gap-2 px-4 pt-3.5 pb-2">
        <div className="min-w-0 flex-1">
          <h2 id={headingId} className="font-semibold">
            {title}
          </h2>
          {description ? <p className="text-[12px] text-ink-3">{description}</p> : null}
        </div>
        {action}
      </header>
      <div className="px-4 pb-4">{children}</div>
    </section>
  );
}

function CsvButton({ params, table }: { params: ReportParams; table: string }) {
  // Normaler Link statt Next-Link: kein Vorabruf (jeder Abruf ist ein protokollierter Export).
  return (
    <a href={`/api/v1/reports/export?${reportSearch(params, { table })}`} download title="Tabelle als CSV-Datei herunterladen" className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "shrink-0 text-ink-2")} data-csv={table}>
      <Download /> CSV
    </a>
  );
}

/** Veränderung zum Vorzeitraum; `goodWhen` bestimmt, ob ein Anstieg gut ist (Farbe nur zusätzlich zu Pfeil und Text). */
function Delta({ value, previous, goodWhen, format = (v: number) => v.toLocaleString("de-DE") }: { value: number | null; previous: number | null; goodWhen: "up" | "down" | "neutral"; format?: (v: number) => string }) {
  if (value === null || previous === null) return <span className="text-[11px] text-ink-3">kein Vergleich</span>;
  const diff = value - previous;
  if (Math.abs(diff) < 1e-9) {
    return (
      <span className="inline-flex items-center gap-0.5 text-[11px] text-ink-3">
        <Minus className="size-3" aria-hidden /> wie im Vorzeitraum
      </span>
    );
  }
  const up = diff > 0;
  const good = goodWhen === "neutral" ? null : (goodWhen === "up") === up;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={cn("inline-flex items-center gap-0.5 text-[11px] tnum", good === null ? "text-ink-3" : good ? "text-ok" : "text-danger")} title={`Vorzeitraum: ${format(previous)}`}>
      <Icon className="size-3" aria-hidden />
      {up ? "+" : "−"}
      {format(Math.abs(diff))} zum Vorzeitraum
    </span>
  );
}

function Kpi({ label, value, sub, delta, href, testId, className: extra }: { label: string; value: React.ReactNode; sub?: React.ReactNode; delta?: React.ReactNode; href?: string; testId?: string; className?: string }) {
  const body = (
    <>
      <span className="block text-[12px] text-ink-2">{label}</span>
      <span className="mt-1 block text-[24px] leading-tight font-semibold tracking-tight tnum">{value}</span>
      {sub ? <span className="mt-0.5 block text-[12px] text-ink-3">{sub}</span> : null}
      {delta ? <span className="mt-1 block">{delta}</span> : null}
    </>
  );
  const className = cn("block min-w-0 rounded-xl border border-line bg-surface px-3.5 py-3", extra);
  return href ? (
    <Link href={href} className={cn(className, "transition-colors hover:border-accent/50 hover:bg-accent-soft/40")} data-kpi={testId} title="Tickets dazu anzeigen">
      {body}
    </Link>
  ) : (
    <div className={className} data-kpi={testId}>
      {body}
    </div>
  );
}

function FilterPicker({ label, options, value, onChange }: { label: string; options: PickerOption[]; value: string[] | undefined; onChange: (v: string[]) => void }) {
  const count = value?.length ?? 0;
  return (
    <Picker
      multiple
      variant="inline"
      label={`Filter ${label}`}
      options={options}
      value={value ?? []}
      onChange={onChange}
      className={cn("border max-md:shrink-0 max-md:rounded-full max-md:px-3", count ? "border-accent/40 bg-accent-soft text-accent hover:bg-accent-soft" : "border-line text-ink-2")}
      renderValue={(selected) => (
        <span className={cn(count ? "text-accent" : "text-ink-2")}>
          {label}
          {count === 1 ? `: ${selected[0]?.label ?? ""}` : count > 1 ? ` (${count})` : ""}
        </span>
      )}
    />
  );
}

const th = "px-2 py-1.5 text-left text-[12px] font-medium text-ink-3";
const td = "px-2 py-1.5";

// ───────────────────────────── Bereiche ─────────────────────────────

function Kpis({ report, params }: { report: ReportDto; params: ReportParams }) {
  const k = report.kpis;
  const p = report.previous;
  const pct = (v: number) => formatPercent(v);
  const slaParts = [k.sla.firstResponse.rate, k.sla.resolution.rate];
  return (
    <div className="space-y-2.5" aria-label="Kennzahlen">
      {/* Menge: Eingang, Lösungen, Bestand, Wiederöffnungen, Aufwand */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
        <Kpi testId="created" label="Neue Tickets" value={k.created.toLocaleString("de-DE")} delta={<Delta value={k.created} previous={p.created} goodWhen="neutral" />} href={ticketsHref(report, params, {})} />
        <Kpi testId="solved" label="Gelöst" value={k.solved.toLocaleString("de-DE")} delta={<Delta value={k.solved} previous={p.solved} goodWhen="up" />} href={ticketsHref(report, params, {}, "solved")} />
        <Kpi testId="open" label="Offen (jetzt)" value={k.openNow.toLocaleString("de-DE")} sub="unabhängig vom Zeitraum" href={ticketsHref(report, params, { status: ACTIVE_STATUSES.join(",") }, "none")} />
        <Kpi
          testId="reopen"
          label="Wiederöffnungsquote"
          value={formatPercent(k.reopenRate)}
          sub={`${k.reopened} von ${k.solved} gelösten`}
          delta={<Delta value={k.reopenRate} previous={p.reopenRate} goodWhen="down" format={pct} />}
          href={ticketsHref(report, params, { reopened: "1" }, "solved")}
        />
        <Kpi className="max-sm:col-span-2" testId="effort" label="Gebuchte Zeit" value={formatHours(k.effort.totalMinutes)} sub={`abrechenbar ${formatHours(k.effort.billableMinutes)} · nicht ${formatHours(k.effort.nonBillableMinutes)}`} />
      </div>
      {/* Tempo und Qualität */}
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <Kpi
          testId="first-response"
          label="Erstreaktion (Median)"
          value={formatDuration(k.firstResponse.median)}
          sub={`P90 ${formatDuration(k.firstResponse.p90)} · Geschäftszeit`}
          delta={<Delta value={k.firstResponse.median} previous={p.firstResponseMedian} goodWhen="down" format={formatDuration} />}
        />
        <Kpi
          testId="resolution"
          label="Lösungszeit (Median)"
          value={formatDuration(k.resolution.median)}
          sub={`P90 ${formatDuration(k.resolution.p90)} · ohne Wartezeit`}
          delta={<Delta value={k.resolution.median} previous={p.resolutionMedian} goodWhen="down" format={formatDuration} />}
          href={ticketsHref(report, params, {}, "solved")}
        />
        <Kpi
          testId="sla"
          label="SLA eingehalten"
          value={slaParts.every((v) => v === null) ? "–" : `${formatPercent(k.sla.firstResponse.rate)}`}
          sub={`Erstreaktion · Lösung ${formatPercent(k.sla.resolution.rate)}`}
          delta={<Delta value={k.sla.firstResponse.rate} previous={p.slaFirstResponseRate} goodWhen="up" format={pct} />}
        />
        <Kpi
          testId="csat"
          label="Zufriedenheit (CSAT)"
          value={formatPercent(k.csat.satisfiedShare)}
          sub={`${k.csat.responded} ${k.csat.responded === 1 ? "Bewertung" : "Bewertungen"} · Rücklauf ${formatPercent(k.csat.responseRate)}`}
          delta={<Delta value={k.csat.satisfiedShare} previous={p.satisfiedShare} goodWhen="up" format={pct} />}
        />
      </div>
    </div>
  );
}

function CsatCard({ report, params }: { report: ReportDto; params: ReportParams }) {
  const c = report.kpis.csat;
  const parts = [
    { key: "SATISFIED" as const, value: c.satisfied, color: "var(--ok)" },
    { key: "NEUTRAL" as const, value: c.neutral, color: "var(--ink-3)" },
    { key: "UNSATISFIED" as const, value: c.unsatisfied, color: "var(--danger)" },
  ];
  return (
    <Card title="Zufriedenheit" description={`${c.sent} Umfragen gesendet, ${c.responded} Bewertungen im Zeitraum`} action={<CsvButton params={params} table="surveys" />}>
      {c.responded === 0 ? (
        <p className="py-6 text-center text-ink-3">Keine Bewertungen im Zeitraum.</p>
      ) : (
        <>
          <SplitBar className="h-3" parts={parts.map((p) => ({ label: p.key, value: p.value, color: p.color }))} />
          <ul className="mt-3 grid grid-cols-3 gap-2 text-center">
            {parts.map((p) => (
              <li key={p.key} className="rounded-lg bg-surface-2 px-2 py-2">
                <span className="block text-[18px]" aria-hidden>
                  {SATISFACTION_EMOJI[p.key]}
                </span>
                <span className="block text-[18px] font-semibold tnum">{p.value}</span>
                <span className="block text-[12px] text-ink-2">{SATISFACTION_LABEL[p.key]}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {report.surveys.some((s) => s.feedback) ? (
        <div className="mt-4">
          <h3 className="mb-1.5 text-[12px] font-medium text-ink-2">Letzte Kommentare</h3>
          <ul className="space-y-2">
            {report.surveys
              .filter((s) => s.feedback)
              .slice(0, 4)
              .map((s) => (
                <li key={`${s.ticketNumber}`} className="rounded-lg border border-line px-3 py-2">
                  <p className="text-[13px] wrap-anywhere">
                    <span aria-label={SATISFACTION_LABEL[s.rating]}>{SATISFACTION_EMOJI[s.rating]}</span> „{s.feedback}“
                  </p>
                  <p className="mt-0.5 text-[12px] text-ink-3">
                    <Link href={`/tickets/${s.ticketNumber}`} className="text-accent hover:underline">
                      #{s.ticketNumber}
                    </Link>{" "}
                    · {s.organization} · {formatDate(s.respondedAt)}
                  </p>
                </li>
              ))}
          </ul>
        </div>
      ) : null}
    </Card>
  );
}

function CustomersCard({ report, params }: { report: ReportDto; params: ReportParams }) {
  const [sort, setSort] = React.useState<"tickets" | "effort">("tickets");
  const rows = [...report.customers].sort((a, b) => (sort === "tickets" ? b.created - a.created || b.effortMinutes - a.effortMinutes : b.effortMinutes - a.effortMinutes || b.created - a.created)).slice(0, 10);
  return (
    <Card
      title="Top-Kunden"
      description={sort === "tickets" ? "nach neuen Tickets im Zeitraum" : "nach gebuchter Zeit im Zeitraum"}
      action={
        <div className="flex items-center gap-1">
          <div role="radiogroup" aria-label="Sortierung der Kunden" className="inline-flex rounded-md border border-line bg-surface-2 p-0.5 text-[12px]">
            {(["tickets", "effort"] as const).map((s) => (
              <button key={s} type="button" role="radio" aria-checked={sort === s} onClick={() => setSort(s)} className={cn("rounded px-2 py-0.5", sort === s ? "bg-surface font-medium text-ink shadow-sm" : "text-ink-2")}>
                {s === "tickets" ? "Tickets" : "Aufwand"}
              </button>
            ))}
          </div>
          <CsvButton params={params} table="customers" />
        </div>
      }
    >
      {rows.length === 0 ? (
        <p className="py-6 text-center text-ink-3">Keine Daten im Zeitraum.</p>
      ) : (
        <div className="scroll-thin relative -mx-2 overflow-x-auto">
          <table className="w-full min-w-[420px]">
            <thead>
              <tr className="border-b border-line">
                <th className={th}>Kunde</th>
                <th className={cn(th, "text-right")}>Neu</th>
                <th className={cn(th, "text-right")}>Gelöst</th>
                <th className={cn(th, "text-right")}>Offen</th>
                <th className={cn(th, "text-right")}>Aufwand</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.organizationId} className="border-b border-line last:border-b-0">
                  <td className={td}>
                    <Link href={ticketsHref(report, { ...params, organizationId: [c.organizationId] }, {})} className="flex min-w-0 items-center gap-2 hover:text-accent">
                      <OrgLogo name={c.name} logoUrl={c.logoUrl} size={22} />
                      <span className="truncate">{c.name}</span>
                    </Link>
                  </td>
                  <td className={cn(td, "text-right tnum")}>{c.created}</td>
                  <td className={cn(td, "text-right tnum")}>{c.solved}</td>
                  <td className={cn(td, "text-right tnum")}>{c.openNow}</td>
                  <td className={cn(td, "text-right tnum")}>{formatHours(c.effortMinutes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function EffortCard({ report, params }: { report: ReportDto; params: ReportParams }) {
  const max = Math.max(1, ...report.effortByServiceType.map((s) => s.totalMinutes));
  return (
    <Card title="Aufwand je Leistungsart" description="gebuchte Zeit nach Leistungsdatum" action={<CsvButton params={params} table="effort" />}>
      <Legend
        items={[
          { label: "abrechenbar", color: "var(--chart-1)" },
          { label: "nicht abrechenbar", color: "var(--chart-2)" },
        ]}
      />
      {report.effortByServiceType.length === 0 ? (
        <p className="py-6 text-center text-ink-3">Keine Zeitbuchungen im Zeitraum.</p>
      ) : (
        <ul className="mt-3 space-y-2.5">
          {report.effortByServiceType.map((s) => (
            <li key={s.serviceTypeId}>
              <div className="flex items-baseline justify-between gap-2 text-[13px]">
                <span className="truncate">{s.name}</span>
                <span className="shrink-0 tnum">
                  <span className="font-medium">{formatHours(s.totalMinutes)}</span>
                  <span className="ml-2 text-[12px] text-ink-3">
                    {formatHours(s.billableMinutes)} abr. · {formatHours(s.nonBillableMinutes)} nicht
                  </span>
                </span>
              </div>
              <div className="mt-1" style={{ width: `${Math.max(3, (s.totalMinutes / max) * 100)}%` }}>
                <SplitBar
                  parts={[
                    { label: "abrechenbar", value: s.billableMinutes, color: "var(--chart-1)" },
                    { label: "nicht abrechenbar", value: s.nonBillableMinutes, color: "var(--chart-2)" },
                  ]}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
      {report.effortByCustomer.length ? (
        <details className="mt-4">
          <summary className="cursor-pointer text-[12px] text-ink-2 select-none hover:text-ink">Nach Kunde und Leistungsart ({report.effortByCustomer.length} Kunden)</summary>
          <div className="scroll-thin relative -mx-2 mt-2 overflow-x-auto">
            <table className="w-full min-w-[420px] text-[13px]">
              <thead>
                <tr className="border-b border-line">
                  <th className={th}>Kunde · Leistungsart</th>
                  <th className={cn(th, "text-right")}>Gesamt</th>
                  <th className={cn(th, "text-right")}>Abrechenbar</th>
                  <th className={cn(th, "text-right")}>Nicht abr.</th>
                </tr>
              </thead>
              <tbody>
                {report.effortByCustomer.map((c) => (
                  <React.Fragment key={c.organizationId}>
                    <tr className="border-b border-line bg-surface-2/50">
                      <td className={cn(td, "font-medium")}>{c.name}</td>
                      <td className={cn(td, "text-right font-medium tnum")}>{formatHours(c.totalMinutes)}</td>
                      <td className={cn(td, "text-right tnum")}>{formatHours(c.billableMinutes)}</td>
                      <td className={cn(td, "text-right tnum")}>{formatHours(c.nonBillableMinutes)}</td>
                    </tr>
                    {c.serviceTypes.map((s) => (
                      <tr key={s.serviceTypeId} className="border-b border-line text-ink-2">
                        <td className={cn(td, "pl-5")}>{s.name}</td>
                        <td className={cn(td, "text-right tnum")}>{formatHours(s.totalMinutes)}</td>
                        <td className={cn(td, "text-right tnum")}>{formatHours(s.billableMinutes)}</td>
                        <td className={cn(td, "text-right tnum")}>{formatHours(s.nonBillableMinutes)}</td>
                      </tr>
                    ))}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ) : null}
    </Card>
  );
}

function AssigneesCard({ report, params }: { report: ReportDto; params: ReportParams }) {
  const rows = report.assignees.filter((a) => a.created || a.solved || a.effortMinutes);
  return (
    <Card title="Bearbeiter" description="Tickets nach aktuellem Bearbeiter, Zeit nach Mitarbeiter der Buchung" action={<CsvButton params={params} table="assignees" />}>
      {rows.length === 0 ? (
        <p className="py-6 text-center text-ink-3">Keine Daten im Zeitraum.</p>
      ) : (
        <div className="scroll-thin relative -mx-2 overflow-x-auto">
          <table className="w-full min-w-[520px] text-[13px]">
            <thead>
              <tr className="border-b border-line">
                <th className={th}>Bearbeiter</th>
                <th className={cn(th, "text-right")}>Neu</th>
                <th className={cn(th, "text-right")}>Gelöst</th>
                <th className={cn(th, "text-right")}>Erstreaktion</th>
                <th className={cn(th, "text-right")}>Lösung</th>
                <th className={cn(th, "text-right")}>CSAT</th>
                <th className={cn(th, "text-right")}>Zeit</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.userId ?? "none"} className="border-b border-line last:border-b-0">
                  <td className={td}>
                    <Link href={ticketsHref(report, { ...params, assignee: [a.userId ?? "none"] }, {})} className="hover:text-accent">
                      {a.name}
                    </Link>
                  </td>
                  <td className={cn(td, "text-right tnum")}>{a.created}</td>
                  <td className={cn(td, "text-right tnum")}>{a.solved}</td>
                  <td className={cn(td, "text-right tnum")}>{formatDuration(a.firstResponseMedian)}</td>
                  <td className={cn(td, "text-right tnum")}>{formatDuration(a.resolutionMedian)}</td>
                  <td className={cn(td, "text-right tnum")} title={`${a.csatResponses} Bewertungen`}>
                    {a.csatResponses ? formatPercent(a.satisfiedShare) : "–"}
                  </td>
                  <td className={cn(td, "text-right tnum")}>{formatHours(a.effortMinutes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

/** Widget „Kontingente“: laufende Periode je Vertrag, Status mit Text (nie Farbe allein). */
export function QuotaList({ quotas }: { quotas: ReportDto["quotas"] }) {
  if (quotas.length === 0) return <p className="py-6 text-center text-ink-3">Keine Verträge mit Kontingent.</p>;
  return (
    <ul className="space-y-3">
      {quotas.map((q) => {
        const ratio = q.ratio ?? 0;
        const state = ratio >= 1 ? "danger" : ratio >= 0.8 ? "warn" : "ok";
        return (
          <li key={q.contractId} data-quota={q.contractId}>
            <div className="flex items-baseline justify-between gap-2 text-[13px]">
              <Link href={`/customers/${q.organizationId}`} className="min-w-0 truncate hover:text-accent">
                <span className="font-medium">{q.organizationName}</span> <span className="text-ink-3">· {q.contractName}</span>
              </Link>
              <span className={cn("shrink-0 text-[12px] font-medium tnum", state === "danger" ? "text-danger" : state === "warn" ? "text-warn" : "text-ink-2")}>
                {state === "danger" ? "aufgebraucht · " : state === "warn" ? "fast verbraucht · " : ""}
                {Math.round(ratio * 100)} %
              </span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-label={`Kontingent ${q.organizationName}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(ratio * 100))}>
              <div className={cn("h-full rounded-full", state === "danger" ? "bg-danger" : state === "warn" ? "bg-warn" : "bg-chart-1")} style={{ width: `${Math.min(100, ratio * 100)}%` }} />
            </div>
            <p className="mt-0.5 text-[11px] text-ink-3 tnum">
              {formatHours(q.usedMinutes)} von {formatHours(q.includedMinutes)} {QUOTA_PERIOD_LABEL[q.quotaPeriod]} · {q.remainingMinutes >= 0 ? `noch ${formatHours(q.remainingMinutes)}` : `${formatHours(-q.remainingMinutes)} darüber`}
              {q.periodEnd ? ` · bis ${formatDate(q.periodEnd)}` : ""}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

function AiCard({ ai }: { ai: NonNullable<ReportDto["ai"]> }) {
  return (
    <Card title="KI-Nutzen" description="Analysen neuer Tickets im Zeitraum">
      <dl className="grid grid-cols-3 gap-2 text-center">
        {[
          ["Analysiert", ai.analyzed.toLocaleString("de-DE")],
          ["Übernommen", `${ai.applied} (${formatPercent(ai.appliedShare)})`],
          ["Bewertung", `👍 ${ai.feedbackUp} · 👎 ${ai.feedbackDown}`],
        ].map(([k, v]) => (
          <div key={k} className="rounded-lg bg-surface-2 px-2 py-2">
            <dt className="text-[12px] text-ink-2">{k}</dt>
            <dd className="mt-0.5 font-semibold tnum">{v}</dd>
          </div>
        ))}
      </dl>
      <table className="mt-3 w-full text-[13px]">
        <thead>
          <tr className="border-b border-line">
            <th className={th}>Tickets (neu im Zeitraum)</th>
            <th className={cn(th, "text-right")}>Anzahl</th>
            <th className={cn(th, "text-right")}>Erstreaktion</th>
            <th className={cn(th, "text-right")}>Lösung</th>
          </tr>
        </thead>
        <tbody>
          {[
            ["mit übernommener Analyse", ai.withAi],
            ["ohne", ai.withoutAi],
          ].map(([label, v]) => {
            const row = v as typeof ai.withAi;
            return (
              <tr key={label as string} className="border-b border-line last:border-b-0">
                <td className={td}>{label as string}</td>
                <td className={cn(td, "text-right tnum")}>{row.tickets}</td>
                <td className={cn(td, "text-right tnum")}>{formatDuration(row.firstResponseMedian)}</td>
                <td className={cn(td, "text-right tnum")}>{formatDuration(row.resolutionMedian)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Card>
  );
}

// ───────────────────────────── Seite ─────────────────────────────

/** Auswertung: Zeitraum und Filter oben, darunter Kennzahlen, Verläufe und Tabellen (auf dem Smartphone untereinander). */
export function ReportScreen() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const params = React.useMemo(() => readParams(new URLSearchParams(searchParams.toString())), [searchParams]);
  const meta = useMeta();
  const customReady = params.period !== "custom" || Boolean(params.from && params.to);
  const report = useReport(params, customReady);
  const data = report.data;

  const update = (patch: Partial<ReportParams>) => {
    const next = { ...params, ...patch };
    router.replace(`${pathname}?${reportSearch(next)}`, { scroll: false });
  };

  const options = React.useMemo(() => {
    const m = meta.data;
    return {
      organization: m?.organizations.map((o) => ({ value: o.id, label: o.name })) ?? [],
      assignee: [{ value: "none", label: "Ohne Bearbeiter" }, ...(m?.users.map((u) => ({ value: u.id, label: u.name })) ?? [])],
      category: [{ value: "none", label: "Ohne Kategorie" }, ...(m?.categories.map((c) => ({ value: c.id, label: c.name })) ?? [])],
      channel: (Object.keys(CHANNEL_LABEL) as TicketChannel[]).map((c) => ({ value: c, label: CHANNEL_LABEL[c] })),
    };
  }, [meta.data]);
  const hasFilter = Boolean(params.organizationId?.length || params.assignee?.length || params.categoryId?.length || params.channel?.length);

  return (
    <div className="h-full overflow-y-auto bg-canvas" data-testid="report-screen">
      <div className="mx-auto max-w-[1400px] px-3 py-4 sm:px-5">
        <div className="mb-3 flex flex-wrap items-end gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1">
            <h1 className="flex items-center gap-2 text-[18px] font-semibold">
              <Gauge className="size-5 text-accent" aria-hidden /> Auswertung
              <Link href="/reports/installed-base" className="ml-2 rounded-md border border-line bg-surface px-2 py-0.5 text-[12px] font-medium text-ink-2 hover:border-accent hover:text-accent">
                Installed Base
              </Link>
            </h1>
            <p className="text-[12px] text-ink-3">
              {data ? (
                <>
                  {data.period.label} · Stand {formatDateTime(data.generatedAt)}
                  {report.isFetching ? " · wird aktualisiert …" : ""}
                </>
              ) : (
                "Kennzahlen, Verläufe und Tabellen"
              )}
            </p>
          </div>
          <div role="radiogroup" aria-label="Zeitraum" className="scroll-thin relative flex max-w-full overflow-x-auto rounded-lg border border-line bg-surface-2 p-0.5">
            {PERIODS.map((p) => (
              <button
                key={p.value}
                type="button"
                role="radio"
                aria-checked={params.period === p.value}
                onClick={() => update({ period: p.value, ...(p.value === "custom" && !params.from ? { from: data?.period.fromDay, to: data?.period.toDay } : {}) })}
                className={cn("shrink-0 rounded-md px-2.5 py-1 text-[13px] whitespace-nowrap pointer-coarse:py-2", params.period === p.value ? "bg-surface font-medium text-ink shadow-sm" : "text-ink-2 hover:text-ink")}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {params.period === "custom" ? (
          <div className="mb-3 flex flex-wrap items-center gap-2 text-[13px]">
            <CalendarRange className="size-4 text-ink-3" aria-hidden />
            <label className="flex items-center gap-1.5">
              von <Input type="date" value={params.from ?? ""} onChange={(e) => update({ from: e.target.value || undefined })} className="h-8 w-40" aria-label="Zeitraum von" />
            </label>
            <label className="flex items-center gap-1.5">
              bis <Input type="date" value={params.to ?? ""} onChange={(e) => update({ to: e.target.value || undefined })} className="h-8 w-40" aria-label="Zeitraum bis" />
            </label>
          </div>
        ) : null}

        <div className="relative mb-4 flex flex-wrap items-center gap-1.5 max-md:-mx-3 max-md:flex-nowrap max-md:overflow-x-auto max-md:px-3 max-md:scroll-x-touch">
          <FilterPicker label="Kunde" options={options.organization} value={params.organizationId} onChange={(v) => update({ organizationId: v.length ? v : undefined })} />
          <FilterPicker label="Bearbeiter" options={options.assignee} value={params.assignee} onChange={(v) => update({ assignee: v.length ? v : undefined })} />
          <FilterPicker label="Kategorie" options={options.category} value={params.categoryId} onChange={(v) => update({ categoryId: v.length ? v : undefined })} />
          <FilterPicker label="Kanal" options={options.channel} value={params.channel} onChange={(v) => update({ channel: v.length ? v : undefined })} />
          {hasFilter ? (
            <Button variant="ghost" size="sm" onClick={() => update({ organizationId: undefined, assignee: undefined, categoryId: undefined, channel: undefined })}>
              Filter zurücksetzen
            </Button>
          ) : null}
        </div>

        <ErrorNote error={report.error} className="mb-3" />
        {!customReady ? <p className="mb-3 text-ink-2">Bitte Beginn und Ende des Zeitraums wählen.</p> : null}

        {!data ? (
          customReady ? (
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
              {Array.from({ length: 10 }, (_, i) => (
                <Skeleton key={i} className="h-[104px] rounded-xl" />
              ))}
            </div>
          ) : null
        ) : (
          <div className={cn("space-y-4 transition-opacity", report.isFetching && "opacity-70")}>
            <Kpis report={data} params={params} />

            <div className="grid gap-4 lg:grid-cols-2">
              <Card title="Eingang und Lösungen" description={`neue und gelöste Tickets je ${data.period.bucket === "day" ? "Tag" : data.period.bucket === "week" ? "Woche" : "Monat"}`} action={<CsvButton params={params} table="series" />}>
                <Legend
                  items={[
                    { label: "Neu", color: "var(--chart-1)" },
                    { label: "Gelöst", color: "var(--chart-2)" },
                  ]}
                />
                <FlowChart series={data.series} />
              </Card>
              <Card title="Offener Bestand" description="Tickets, die am Ende des Intervalls noch nicht gelöst waren">
                <BacklogChart series={data.series} />
              </Card>
            </div>

            <div className="grid items-start gap-4 lg:grid-cols-3">
              <Card title="Eingang nach Wochentag und Uhrzeit" description="Anlage neuer Tickets (Berliner Zeit)" className="lg:col-span-2">
                <Heatmap grid={data.heatmap} />
              </Card>
              <CsatCard report={data} params={params} />
            </div>

            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              <Card title="Tickets je Kategorie" description="neu im Zeitraum · Lösungszeit (Median)" action={<CsvButton params={params} table="categories" />}>
                <BarList
                  valueLabel="neue Tickets"
                  rows={data.categories.map((c) => ({
                    key: c.categoryId ?? "none",
                    label: c.name,
                    value: c.created,
                    detail: c.resolutionMedian !== null ? formatDuration(c.resolutionMedian) : undefined,
                    href: ticketsHref(data, { ...params, categoryId: [c.categoryId ?? "none"] }, {}),
                  }))}
                />
              </Card>
              <Card title="Tickets je Kanal" description="neu im Zeitraum · Erstreaktion (Median)" action={<CsvButton params={params} table="channels" />}>
                <BarList
                  valueLabel="neue Tickets"
                  rows={data.channels.map((c) => ({
                    key: c.channel,
                    label: CHANNEL_LABEL[c.channel as TicketChannel] ?? c.channel,
                    value: c.created,
                    detail: c.firstResponseMedian !== null ? formatDuration(c.firstResponseMedian) : undefined,
                    href: ticketsHref(data, { ...params, channel: [c.channel] }, {}),
                  }))}
                />
              </Card>
              <Card title="Kontingente" description="laufende Periode je Vertrag" action={<CsvButton params={params} table="quotas" />} id="kontingente" className="md:col-span-2 xl:col-span-1">
                <QuotaList quotas={data.quotas} />
              </Card>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <CustomersCard report={data} params={params} />
              <EffortCard report={data} params={params} />
            </div>

            <AssigneesCard report={data} params={params} />
            {data.ai ? (
              <div className="grid gap-4 lg:grid-cols-2">
                <AiCard ai={data.ai} />
              </div>
            ) : null}

            <p className="flex items-start gap-1.5 pb-4 text-[12px] text-ink-3">
              <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              Zeiten in Geschäftszeit der SLA-Richtlinie des Tickets (mit Feiertagen); Lösungszeit ohne Wartezeit auf Kunde oder Dritte. Tickets im Papierkorb und zusammengeführte Tickets zählen nicht mit. Zu sehen sind nur Kunden, auf die Sie Zugriff haben.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
