"use client";

import Link from "next/link";
import * as React from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipContentProps } from "recharts";
import type { ReportDto } from "@/lib/client/reports";
import { cn } from "@/lib/utils";

/**
 * Diagramme der Auswertung. Farben nur über die Variablen `--chart-1`/`--chart-2` (hell und dunkel geprüft) bzw. die
 * Statusfarben mit Beschriftung; Achsen und Raster zurückhaltend; jede Reihe mit Legende und Tooltip, damit die
 * Bedeutung nie allein an der Farbe hängt. Säulen- und Balkenlisten sind normales HTML (zugänglich, klickbar).
 */

type Series = ReportDto["series"];

const axisTick = { fill: "var(--ink-3)", fontSize: 11 };

function ChartTooltip({ active, payload, label, unit }: Partial<TooltipContentProps<number, string>> & { unit?: string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-md border border-line bg-surface px-2.5 py-1.5 text-[12px] shadow-[var(--shadow-pop)]">
      <p className="mb-0.5 font-medium">{label}</p>
      {payload.map((p) => (
        <p key={String(p.dataKey)} className="flex items-center gap-1.5 text-ink-2">
          <span className="inline-block size-2 rounded-[2px]" style={{ background: p.color }} aria-hidden />
          {p.name}: <span className="tnum font-medium text-ink">{p.value}</span>
          {unit ? ` ${unit}` : ""}
        </p>
      ))}
    </div>
  );
}

export function Legend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-3 gap-y-1 text-[12px] text-ink-2" aria-label="Legende">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-1.5">
          <span className="inline-block size-2.5 rounded-[3px]" style={{ background: i.color }} aria-hidden />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

/** Eingang und Lösungen je Intervall – zwei Säulen nebeneinander, gemeinsame Achse. */
export function FlowChart({ series }: { series: Series }) {
  const dense = series.length > 31;
  return (
    <div className="h-[220px] w-full" role="img" aria-label={`Neue und gelöste Tickets je ${series.length > 60 ? "Woche" : "Tag"}: insgesamt ${series.reduce((a, s) => a + s.created, 0)} neu, ${series.reduce((a, s) => a + s.solved, 0)} gelöst.`}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={series} margin={{ top: 6, right: 4, bottom: 0, left: -18 }} barGap={2} barCategoryGap={dense ? "12%" : "22%"}>
          <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
          <XAxis dataKey="label" tick={axisTick} tickLine={false} axisLine={{ stroke: "var(--line)" }} interval="preserveStartEnd" minTickGap={14} />
          <YAxis allowDecimals={false} tick={axisTick} tickLine={false} axisLine={false} width={40} />
          <Tooltip cursor={{ fill: "var(--surface-2)" }} content={<ChartTooltip />} />
          <Bar dataKey="created" name="Neu" fill="var(--chart-1)" radius={[3, 3, 0, 0]} maxBarSize={18} isAnimationActive={false} />
          <Bar dataKey="solved" name="Gelöst" fill="var(--chart-2)" radius={[3, 3, 0, 0]} maxBarSize={18} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Offener Bestand am Ende jedes Intervalls. */
export function BacklogChart({ series }: { series: Series }) {
  const last = series.at(-1)?.backlog ?? 0;
  return (
    <div className="h-[220px] w-full" role="img" aria-label={`Offener Bestand im Verlauf, zuletzt ${last} Tickets.`}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={series} margin={{ top: 6, right: 4, bottom: 0, left: -18 }}>
          <defs>
            <linearGradient id="backlog-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.22} />
              <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
          <XAxis dataKey="label" tick={axisTick} tickLine={false} axisLine={{ stroke: "var(--line)" }} interval="preserveStartEnd" minTickGap={14} />
          <YAxis allowDecimals={false} tick={axisTick} tickLine={false} axisLine={false} width={40} />
          <Tooltip cursor={{ stroke: "var(--line-strong)" }} content={<ChartTooltip />} />
          <Area type="monotone" dataKey="backlog" name="Offen" stroke="var(--chart-1)" strokeWidth={2} fill="url(#backlog-fill)" dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--surface)" }} isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

const DAYS = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];

/** Eingang nach Wochentag × Stunde: eine Farbe, hell → dunkel; Wert im Tooltip und für Screenreader in der Tabelle. */
export function Heatmap({ grid }: { grid: number[][] }) {
  const max = Math.max(1, ...grid.flat());
  const total = grid.flat().reduce((a, b) => a + b, 0);
  return (
    <div>
      {/* relative: Die unsichtbaren Beschriftungen (sr-only, absolut positioniert) bleiben im scrollenden Bereich. */}
      <div className="scroll-thin relative overflow-x-auto">
        <table className="w-full min-w-[420px] table-fixed border-separate border-spacing-[3px] text-[10px] text-ink-3" aria-label={`Eingang nach Wochentag und Uhrzeit, ${total} Tickets`}>
          <thead>
            <tr>
              <th className="w-7" />
              {Array.from({ length: 24 }, (_, h) => (
                <th key={h} scope="col" className="font-normal">
                  {h % 3 === 0 ? h : <span className="sr-only">{h}</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid.map((row, d) => (
              <tr key={d}>
                <th scope="row" className="pr-1 text-left font-normal">
                  {DAYS[d]}
                </th>
                {row.map((n, h) => {
                  const level = n === 0 ? 0 : 0.12 + 0.88 * (n / max);
                  return (
                    <td
                      key={h}
                      title={`${DAYS[d]}, ${h}–${h + 1} Uhr: ${n} ${n === 1 ? "Ticket" : "Tickets"}`}
                      className="h-6 rounded-[3px]"
                      style={{ background: n === 0 ? "var(--surface-2)" : `color-mix(in oklab, var(--chart-1) ${Math.round(level * 100)}%, var(--surface))` }}
                    >
                      <span className="sr-only">{n}</span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex items-center justify-end gap-1.5 text-[11px] text-ink-3" aria-hidden>
        weniger
        {[0.12, 0.4, 0.7, 1].map((l) => (
          <span key={l} className="inline-block size-3 rounded-[3px]" style={{ background: `color-mix(in oklab, var(--chart-1) ${l * 100}%, var(--surface))` }} />
        ))}
        mehr
      </div>
    </div>
  );
}

/** Balkenliste (eine Reihe, eine Farbe) – jede Zeile optional als Link zur gefilterten Ticketliste. */
export function BarList({ rows, valueLabel }: { rows: { key: string; label: React.ReactNode; value: number; detail?: React.ReactNode; href?: string }[]; valueLabel: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (rows.length === 0) return <p className="py-6 text-center text-ink-3">Keine Daten im Zeitraum.</p>;
  return (
    <ul className="space-y-1.5">
      {rows.map((r) => {
        const content = (
          <>
            <span className="flex items-baseline justify-between gap-3 text-[13px]">
              <span className="min-w-0 truncate">{r.label}</span>
              <span className="shrink-0 tnum">
                <span className="font-medium">{r.value}</span>
                <span className="sr-only"> {valueLabel}</span>
                {r.detail ? <span className="ml-2 text-[12px] text-ink-3">{r.detail}</span> : null}
              </span>
            </span>
            <span className="mt-1 block h-1.5 rounded-full bg-surface-2">
              <span className="block h-full rounded-full bg-chart-1" style={{ width: `${Math.max(r.value ? 2 : 0, (r.value / max) * 100)}%` }} />
            </span>
          </>
        );
        return (
          <li key={r.key}>
            {r.href ? (
              <Link href={r.href} className="-mx-1.5 block rounded-md px-1.5 py-1 hover:bg-surface-2">
                {content}
              </Link>
            ) : (
              <div className="py-1">{content}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Zwei Anteile eines Ganzen nebeneinander (z. B. abrechenbar / nicht abrechenbar) mit 2 px Abstand. */
export function SplitBar({ parts, className }: { parts: { label: string; value: number; color: string }[]; className?: string }) {
  const total = parts.reduce((a, p) => a + p.value, 0);
  return (
    <span className={cn("flex h-2 gap-[2px] overflow-hidden rounded-full bg-surface-2", className)} aria-hidden>
      {total > 0 ? parts.filter((p) => p.value > 0).map((p) => <span key={p.label} className="h-full first:rounded-l-full last:rounded-r-full" style={{ width: `${(p.value / total) * 100}%`, background: p.color }} />) : null}
    </span>
  );
}
