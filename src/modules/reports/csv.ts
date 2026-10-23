import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { CHANNEL_LABEL, QUOTA_PERIOD_LABEL, SATISFACTION_LABEL } from "@/lib/labels";
import { audit } from "@/modules/audit/audit";
import { decimal, toCsv } from "@/modules/time/csv";
import { getReport, type Report } from "./service";
import type { ReportQuery, ReportTable } from "./schemas";

/**
 * CSV-Export jeder Tabelle der Auswertung (Semikolon, Dezimalkomma, UTF-8 mit BOM; Formel-Injektion entschärft wie beim
 * Abrechnungsexport). Zeiten in Stunden mit zwei Nachkommastellen. Jeder Export steht im Audit-Log – mit Tabelle,
 * Zeitraum, Filtern und Zeilenzahl, ohne Inhalte.
 */

const h = (minutes: number | null | undefined) => (minutes === null || minutes === undefined ? "" : decimal(minutes / 60));
const pct = (value: number | null | undefined) => (value === null || value === undefined ? "" : decimal(value, 1));
const day = (d: Date) => d.toISOString().slice(0, 10);

const TITLES: Record<ReportTable, string> = {
  series: "verlauf",
  customers: "kunden",
  effort: "aufwand",
  categories: "kategorien",
  channels: "kanaele",
  assignees: "bearbeiter",
  surveys: "bewertungen",
  quotas: "kontingente",
};

export function reportTableCsv(report: Report, table: ReportTable): { csv: string; rows: number } {
  let header: string[];
  let rows: (string | number | null)[][];
  switch (table) {
    case "series":
      header = ["Beginn", "Neue Tickets", "Gelöste Tickets", "Offen am Ende"];
      rows = report.series.map((s) => [s.key, s.created, s.solved, s.backlog]);
      break;
    case "customers":
      header = ["Kunde", "Neue Tickets", "Gelöste Tickets", "Offen (jetzt)", "Aufwand (h)", "Abrechenbar (h)", "Nicht abrechenbar (h)"];
      rows = report.customers.map((c) => [c.name, c.created, c.solved, c.openNow, h(c.effortMinutes), h(c.billableMinutes), h(c.nonBillableMinutes)]);
      break;
    case "effort":
      header = ["Kunde", "Leistungsart", "Aufwand (h)", "Abrechenbar (h)", "Nicht abrechenbar (h)"];
      rows = report.effortByCustomer.flatMap((c) => c.serviceTypes.map((s) => [c.name, s.name, h(s.totalMinutes), h(s.billableMinutes), h(s.nonBillableMinutes)]));
      break;
    case "categories":
      header = ["Kategorie", "Neue Tickets", "Gelöste Tickets", "Lösungszeit Median (h, Geschäftszeit)"];
      rows = report.categories.map((c) => [c.name, c.created, c.solved, h(c.resolutionMedian)]);
      break;
    case "channels":
      header = ["Kanal", "Neue Tickets", "Gelöste Tickets", "Erstreaktion Median (h, Geschäftszeit)", "Lösungszeit Median (h, Geschäftszeit)"];
      rows = report.channels.map((c) => [CHANNEL_LABEL[c.channel as keyof typeof CHANNEL_LABEL] ?? c.channel, c.created, c.solved, h(c.firstResponseMedian), h(c.resolutionMedian)]);
      break;
    case "assignees":
      header = ["Bearbeiter", "Neue Tickets", "Gelöste Tickets", "Erstreaktion Median (h)", "Lösungszeit Median (h)", "Bewertungen", "Zufrieden (%)", "Gebuchte Zeit (h)"];
      rows = report.assignees.map((a) => [a.name, a.created, a.solved, h(a.firstResponseMedian), h(a.resolutionMedian), a.csatResponses, pct(a.satisfiedShare), h(a.effortMinutes)]);
      break;
    case "surveys":
      header = ["Bewertet am", "Ticket", "Betreff", "Kunde", "Ansprechpartner", "Bewertung", "Kommentar", "Bearbeiter", "Weg"];
      rows = report.surveys.map((s) => [day(new Date(s.respondedAt)), s.ticketNumber, s.subject, s.organization, s.contact, SATISFACTION_LABEL[s.rating], s.feedback, s.assignee, s.channel === "PORTAL" ? "Kundenportal" : "E-Mail"]);
      break;
    case "quotas":
      header = ["Kunde", "Vertrag", "Periode", "Beginn", "Ende", "Enthalten (h)", "Verbraucht (h)", "Verbleibend (h)", "Verbrauch (%)"];
      rows = report.quotas.map((q) => [q.organizationName, q.contractName, QUOTA_PERIOD_LABEL[q.quotaPeriod], q.periodStart, q.periodEnd, h(q.includedMinutes), h(q.usedMinutes), h(q.remainingMinutes), q.ratio === null ? "" : decimal(q.ratio * 100, 1)]);
      break;
  }
  return { csv: toCsv(header, rows), rows: rows.length };
}

/** Export einer Tabelle als Datei – protokolliert (Daten verlassen das System). */
export async function exportReportTable(ctx: Ctx, query: ReportQuery & { table: ReportTable }, now: Date = new Date()) {
  const report = await getReport(ctx, query, now);
  const { csv, rows } = reportTableCsv(report, query.table);
  await audit(prisma, ctx, {
    action: "report.export",
    entityType: "report",
    entityId: query.table,
    metadata: {
      table: query.table,
      period: report.period.period,
      from: report.period.fromDay,
      to: report.period.toDay,
      rows,
      ...(query.organizationId?.length ? { organizationIds: query.organizationId } : {}),
      ...(query.assignee?.length ? { assignee: query.assignee } : {}),
      ...(query.categoryId?.length ? { categoryId: query.categoryId } : {}),
      ...(query.channel?.length ? { channel: query.channel } : {}),
    },
  });
  return { csv, fileName: `auswertung-${TITLES[query.table]}-${report.period.fromDay}-bis-${report.period.toDay}.csv` };
}
