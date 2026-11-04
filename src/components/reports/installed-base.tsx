"use client";

import { ArrowLeft, Download, Server } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { TeamViewerId } from "@/components/common/teamviewer-id";
import { Input } from "@/components/ui/input";
import { EmptyState, ErrorNote, Skeleton } from "@/components/ui/misc";
import { useInstalledBase, type InstalledBaseDto } from "@/lib/client/installed-base";
import { formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import { BarList } from "./charts";

/**
 * Installed Base: Welche SAP-Business-One-, SQL-Server- und HANA-Versionen laufen bei unseren Kunden? Grundlage ist
 * die Systemdiagnose der Monitoring-Agenten. Oben die Verteilung je Version, darunter alle Rechner (filterbar, als CSV).
 */
export function InstalledBaseScreen() {
  const base = useInstalledBase();
  const [q, setQ] = React.useState("");
  const data = base.data;
  const rows = React.useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!data || !needle) return data?.rows ?? [];
    return data.rows.filter((r) =>
      [r.organization.name, r.name, r.hostname, r.facts?.sapB1?.version, r.facts?.sqlServer?.name, r.facts?.hana?.version, r.facts?.os].some((v) => v?.toLowerCase().includes(needle)),
    );
  }, [data, q]);

  return (
    <div className="h-full overflow-y-auto bg-canvas" data-testid="installed-base">
      <div className="mx-auto max-w-[1400px] space-y-4 px-3 py-4 sm:px-5">
        <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1">
            <Link href="/reports" className="mb-1 inline-flex items-center gap-1 text-[12px] text-ink-3 hover:text-ink">
              <ArrowLeft className="size-3.5" aria-hidden /> Auswertung
            </Link>
            <h1 className="flex items-center gap-2 text-[18px] font-semibold">
              <Server className="size-5 text-accent" aria-hidden /> Installed Base
            </h1>
            <p className="text-[12px] text-ink-3">
              {data ? `${data.summary.customers} Kunden · ${data.summary.machines} Rechner mit Agent · ${data.summary.withDiagnosis} mit Systemdiagnose` : "Versionen bei unseren Kunden aus der Systemdiagnose der Agenten"}
            </p>
          </div>
          <a href="/api/v1/reports/installed-base?format=csv" className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-surface px-3 text-[13px] font-medium hover:bg-surface-2">
            <Download className="size-4" aria-hidden /> CSV
          </a>
        </div>

        <ErrorNote error={base.error} />
        {base.isLoading ? (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className="h-48" />
            ))}
          </div>
        ) : data && data.rows.length === 0 ? (
          <EmptyState icon={<Server />} title="Noch keine Agenten" hint="Sobald Monitoring-Agenten bei Kunden laufen, erscheinen hier deren SAP-, SQL- und HANA-Versionen." />
        ) : data ? (
          <>
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
              <Summary title="SAP Business One" rows={data.summary.sapB1} />
              <Summary title="SQL Server" rows={data.summary.sqlServer} />
              <Summary title="SAP HANA" rows={data.summary.hana} />
              <Summary title="Betriebssystem" rows={data.summary.os} />
            </div>
            <Machines rows={rows} q={q} onQ={setQ} />
          </>
        ) : null}
      </div>
    </div>
  );
}

function Summary({ title, rows }: { title: string; rows: InstalledBaseDto["summary"]["sapB1"] }) {
  return (
    <section className="rounded-lg border border-line bg-surface px-4 py-3.5" aria-label={title}>
      <h2 className="mb-2 text-[14px] font-semibold">{title}</h2>
      {rows.length === 0 ? <p className="py-3 text-[13px] text-ink-3">Nicht gefunden.</p> : <BarList rows={rows.map((r) => ({ key: r.key, label: r.key, value: r.value }))} valueLabel="Rechner" />}
    </section>
  );
}

function Machines({ rows, q, onQ }: { rows: InstalledBaseDto["rows"]; q: string; onQ: (q: string) => void }) {
  return (
    <section className="rounded-lg border border-line bg-surface" aria-label="Rechner">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        <h2 className="text-[14px] font-semibold">Rechner</h2>
        <Input value={q} onChange={(e) => onQ(e.target.value)} placeholder="Kunde, Rechner, Version …" aria-label="Rechner filtern" className="ml-auto h-8 w-64 max-sm:w-full" />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[900px] border-collapse text-left text-[13px]">
          <thead className="text-[12px] text-ink-3">
            <tr className="h-8 border-b border-line">
              <th className="pl-4 font-medium">Kunde</th>
              <th className="font-medium">Rechner</th>
              <th className="font-medium">SAP Business One</th>
              <th className="font-medium">Datenbank</th>
              <th className="font-medium">Betriebssystem</th>
              <th className="font-medium">Fernwartung</th>
              <th className="pr-4 font-medium">Diagnose</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.agentId} className="border-b border-line align-top last:border-b-0">
                <td className="py-2 pl-4">
                  <Link href={`/customers/${r.organization.id}`} className="font-medium hover:text-accent">
                    {r.organization.name}
                  </Link>
                </td>
                <td className="py-2">
                  <span className="flex items-center gap-1.5">
                    <span className={cn("size-1.5 shrink-0 rounded-full", r.status === "online" ? "bg-ok" : r.status === "offline" ? "bg-danger" : "bg-ink-3")} title={r.status} aria-hidden />
                    {r.name}
                  </span>
                  {r.hostname && r.hostname !== r.name ? <span className="block text-[12px] text-ink-3">{r.hostname}</span> : null}
                </td>
                <td className="py-2">{r.facts?.sapB1 ? (r.facts.sapB1.version ?? "Version unbekannt") : <span className="text-ink-3">–</span>}</td>
                <td className="py-2">
                  {r.facts?.sqlServer ? <span className="block">{r.facts.sqlServer.name.replace(/^Microsoft /, "").replace(/\s*\(64-bit\)/i, "")} <span className="text-ink-3">{r.facts.sqlServer.version}</span></span> : null}
                  {r.facts?.hana ? <span className="block">SAP HANA <span className="text-ink-3">{r.facts.hana.version ?? ""}</span></span> : null}
                  {!r.facts?.sqlServer && !r.facts?.hana ? <span className="text-ink-3">–</span> : null}
                </td>
                <td className="py-2 text-ink-2">{r.facts?.os ?? "–"}</td>
                <td className="py-2">{r.facts?.teamViewerId ? <TeamViewerId id={r.facts.teamViewerId} /> : <span className="text-ink-3">–</span>}</td>
                <td className="py-2 pr-4 text-[12px] text-ink-3">
                  {r.inventoryAt ? formatRelative(r.inventoryAt) : "noch keine"}
                  {r.agentVersion ? <span className="block">Agent {r.agentVersion}</span> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
