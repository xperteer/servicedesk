import { z } from "zod";
import { TicketChannel } from "@/generated/prisma/enums";
import { REPORT_PERIODS } from "./period";

/** Liste aus der Adresszeile: wiederholter Parameter oder kommagetrennt (`?organizationId=a,b`). */
const list = (item: z.ZodType<string>) =>
  z.preprocess((v) => {
    if (v === undefined || v === null || v === "") return undefined;
    const values = (Array.isArray(v) ? v : [v]).flatMap((x) => String(x).split(",")).map((x) => x.trim()).filter(Boolean);
    return values.length ? values : undefined;
  }, z.array(item).max(100).optional());

const id = z.string().min(1).max(64);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Datum im Format JJJJ-MM-TT");

/** Filter und Zeitraum der Auswertung (`GET /api/v1/reports`, `GET /api/v1/reports/export`). */
export const reportQuerySchema = z.object({
  period: z.enum(REPORT_PERIODS).default("30d"),
  from: day.optional(),
  to: day.optional(),
  organizationId: list(id),
  /** Benutzer-IDs sowie „none“ (ohne Bearbeiter). Beim Aufwand: der Mitarbeiter der Zeitbuchung. */
  assignee: list(id),
  /** Kategorie-IDs sowie „none“ (ohne Kategorie). */
  categoryId: list(id),
  channel: list(z.enum(TicketChannel)),
});
export type ReportQuery = z.output<typeof reportQuerySchema>;

export const REPORT_TABLES = ["series", "customers", "effort", "categories", "channels", "assignees", "surveys", "quotas"] as const;
export type ReportTable = (typeof REPORT_TABLES)[number];

export const reportExportQuerySchema = reportQuerySchema.extend({ table: z.enum(REPORT_TABLES) });
