import { api, parseQuery } from "@/lib/api";
import { reportQuerySchema } from "@/modules/reports/schemas";
import { getReport } from "@/modules/reports/service";

/** Auswertung: Kennzahlen, Verläufe und Tabellen für Zeitraum und Filter – immer im Kundenumfang des Benutzers. */
export const GET = api({ permission: "report.read" }, ({ req, ctx }) => getReport(ctx, parseQuery(req, reportQuerySchema)));
