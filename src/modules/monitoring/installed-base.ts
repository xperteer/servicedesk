import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { assertCan, orgScopeWhere } from "@/modules/auth/permissions";
import { inventorySchema, type Inventory } from "./schemas";

/**
 * Installed Base: Was läuft bei unseren Kunden? Aus der Systemdiagnose der Monitoring-Agenten werden die für den
 * Support wichtigen Angaben je Rechner verdichtet – SAP Business One, SQL Server, SAP HANA, Crystal Reports,
 * Betriebssystem, TeamViewer – und über alle Kunden gezählt (je Version). Grundlage sind nur Namen und Versionen
 * installierter Programme; nichts wird beim Kunden zusätzlich abgefragt.
 */

export type ProductVersion = { name: string; version: string | null };

export type SupportFacts = {
  sapB1: ProductVersion | null;
  sqlServer: ProductVersion | null;
  hana: ProductVersion | null;
  crystal: ProductVersion | null;
  os: string;
  teamViewerId: string | null;
};

type Software = Inventory["software"][number];

/** Versionen wie „10.00.250“ oder „15.0.4345.5“ vergleichen (fehlende Teile = 0). */
function compareVersions(a: string | null | undefined, b: string | null | undefined): number {
  const pa = (a ?? "").split(/[^0-9]+/).filter(Boolean).map(Number);
  const pb = (b ?? "").split(/[^0-9]+/).filter(Boolean).map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Wählt aus passenden Einträgen den mit dem höchsten Rang (Bevorzugung je Name), sonst die höchste Version. */
function pick(software: Software[], match: (s: Software) => boolean, rank: (s: Software) => number = () => 0): ProductVersion | null {
  const candidates = software.filter(match);
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => rank(b) - rank(a) || compareVersions(b.version, a.version));
  const best = candidates[0]!;
  return { name: best.name, version: best.version ?? null };
}

const SQL_TOOLS = /management studio|native client|odbc|oledb|setup|browser|vss|writer|telemetry|policies|shared|t-sql|dac|compatibility|report|integration|language|clr|redist|sdk|data-tier|documentation|bootstrap/i;

export function supportFacts(inv: Inventory): SupportFacts {
  const sw = inv.software;
  return {
    sapB1: pick(
      sw,
      (s) => /business ?one/i.test(s.name) && !/crystal|odbc|driver|integration framework|b1if/i.test(s.name),
      (s) => (/server(?! tools)/i.test(s.name) ? 3 : /server tools/i.test(s.name) ? 2 : /client/i.test(s.name) ? 1 : 0),
    ),
    sqlServer: pick(
      sw,
      (s) => /^microsoft sql server \d{4}/i.test(s.name) && !SQL_TOOLS.test(s.name),
      (s) => Number(/(\d{4})/.exec(s.name)?.[1] ?? 0),
    ),
    hana: pick(sw, (s) => /\bhana\b|\bhdb\b/i.test(s.name) && !/client|studio|odbc/i.test(s.name)) ?? pick(sw, (s) => /\bhana\b/i.test(s.name)),
    crystal: pick(sw, (s) => /crystal reports/i.test(s.name)),
    os: [inv.os.name, inv.os.version, inv.os.build ? `Build ${inv.os.build}` : null].filter(Boolean).join(" "),
    teamViewerId: inv.teamViewer?.id ?? null,
  };
}

/** Kurzform einer Version für die Zählung, z. B. „SQL Server 2019“ oder „SAP Business One 10.00.250“. */
function label(p: ProductVersion | null, fallbackName: string): string | null {
  if (!p) return null;
  const year = /sql server (\d{4})/i.exec(p.name)?.[1];
  if (year) return `SQL Server ${year}`;
  return p.version ? `${fallbackName} ${p.version}` : fallbackName;
}

export async function getInstalledBase(ctx: Ctx) {
  assertCan(ctx, "report.read");
  assertCan(ctx, "customer.read");
  const agents = await prisma.monitorAgent.findMany({
    where: { enrolledAt: { not: null }, ...orgScopeWhere(ctx) },
    select: { id: true, name: true, hostname: true, version: true, isActive: true, offlineSince: true, inventory: true, inventoryAt: true, organization: { select: { id: true, name: true, isActive: true } } },
    orderBy: [{ organization: { name: "asc" } }, { name: "asc" }],
  });
  const rows = agents.map((a) => {
    const parsed = a.inventory ? inventorySchema.safeParse(a.inventory) : null;
    const facts = parsed?.success ? supportFacts(parsed.data) : null;
    return {
      agentId: a.id,
      organization: a.organization,
      name: a.name,
      hostname: a.hostname,
      agentVersion: a.version,
      status: !a.isActive ? ("disabled" as const) : a.offlineSince ? ("offline" as const) : ("online" as const),
      inventoryAt: a.inventoryAt,
      facts,
    };
  });
  const count = (labels: (string | null)[]) => {
    const map = new Map<string, number>();
    for (const l of labels) if (l) map.set(l, (map.get(l) ?? 0) + 1);
    return [...map.entries()].map(([key, value]) => ({ key, value })).sort((a, b) => b.value - a.value || a.key.localeCompare(b.key, "de"));
  };
  const withFacts = rows.filter((r) => r.facts);
  return {
    rows,
    summary: {
      customers: new Set(rows.map((r) => r.organization.id)).size,
      machines: rows.length,
      withDiagnosis: withFacts.length,
      sapB1: count(withFacts.map((r) => label(r.facts!.sapB1, "SAP Business One"))),
      sqlServer: count(withFacts.map((r) => label(r.facts!.sqlServer, "SQL Server"))),
      hana: count(withFacts.map((r) => label(r.facts!.hana, "SAP HANA"))),
      os: count(withFacts.map((r) => r.facts!.os.replace(/\s+Build .*$/, "") || null)),
      agentVersions: count(rows.map((r) => (r.agentVersion ? `Agent ${r.agentVersion}` : null))),
    },
  };
}
export type InstalledBase = Awaited<ReturnType<typeof getInstalledBase>>;

const csvCell = (v: string | number | null | undefined) => {
  const s = v === null || v === undefined ? "" : String(v);
  // Formeln in Tabellenprogrammen unterbinden.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[";\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** CSV (Semikolon, UTF-8 mit BOM) für Excel. */
export function installedBaseCsv(base: InstalledBase): string {
  const head = ["Kunde", "Rechner", "Hostname", "Status", "SAP Business One", "SAP-B1-Version", "SQL Server", "SQL-Version", "SAP HANA", "HANA-Version", "Crystal Reports", "Betriebssystem", "TeamViewer-ID", "Agent", "Diagnose vom"];
  const lines = base.rows.map((r) =>
    [
      r.organization.name,
      r.name,
      r.hostname,
      r.status,
      r.facts?.sapB1?.name,
      r.facts?.sapB1?.version,
      r.facts?.sqlServer?.name,
      r.facts?.sqlServer?.version,
      r.facts?.hana?.name,
      r.facts?.hana?.version,
      r.facts?.crystal?.version,
      r.facts?.os,
      r.facts?.teamViewerId,
      r.agentVersion,
      r.inventoryAt?.toISOString(),
    ]
      .map(csvCell)
      .join(";"),
  );
  return "﻿" + [head.join(";"), ...lines].join("\r\n");
}
