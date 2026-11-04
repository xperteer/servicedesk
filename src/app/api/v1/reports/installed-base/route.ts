import { api } from "@/lib/api";
import { getInstalledBase, installedBaseCsv } from "@/modules/monitoring/installed-base";

/** Installed Base aller Kunden (aus der Systemdiagnose der Agenten); `?format=csv` für Excel. */
export const GET = api({ permission: "report.read" }, async ({ req, ctx }) => {
  const base = await getInstalledBase(ctx);
  if (req.nextUrl.searchParams.get("format") === "csv") {
    return new Response(installedBaseCsv(base), {
      headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="installed-base.csv"', "cache-control": "private, no-store" },
    });
  }
  return base;
});
