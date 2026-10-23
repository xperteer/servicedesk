import { api, parseQuery } from "@/lib/api";
import { exportReportTable } from "@/modules/reports/csv";
import { reportExportQuerySchema } from "@/modules/reports/schemas";

/** CSV-Export einer Tabelle der Auswertung (`table`), mit denselben Filtern wie die Ansicht. Jeder Abruf steht im Audit-Log. */
export const GET = api({ permission: "report.read" }, async ({ req, ctx }) => {
  const { csv, fileName } = await exportReportTable(ctx, parseQuery(req, reportExportQuerySchema));
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${fileName}"`,
      "cache-control": "private, no-store",
    },
  });
});
