import { api } from "@/lib/api";
import { getExportCsv } from "@/modules/time/service";

/** Lädt die gespeicherte CSV-Datei eines Exports (unverändert, mit Prüfsumme im Header). */
export const GET = api<{ id: string }>({ permission: "time.export" }, async ({ ctx, params }) => {
  const batch = await getExportCsv(ctx, params.id);
  return new Response(batch.csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="abrechnung-export-${String(batch.number).padStart(4, "0")}.csv"`,
      "x-content-sha256": batch.csvSha256,
      "cache-control": "private, no-store",
    },
  });
});
