import { z } from "zod";
import { api, parseBody, parseQuery } from "@/lib/api";
import { holidaySettingsSchema } from "@/modules/tickets/holiday-schemas";
import { getHolidaySettings, updateHolidaySettings } from "@/modules/tickets/holiday-service";

/** Feiertagskalender der SLA mit den Feiertagen eines Jahres (Standard: laufendes Jahr). */
export const GET = api({ permission: "catalog.manage" }, ({ req, ctx }) => {
  const { year } = parseQuery(req, z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() }));
  return getHolidaySettings(ctx, year ?? new Date().getFullYear());
});

/** Gesetzliche Feiertage ein/aus und Bundesland. Die Fristen offener Tickets berechnet danach der Worker neu. */
export const PUT = api({ permission: "catalog.manage" }, async ({ req, ctx }) => {
  await updateHolidaySettings(ctx, await parseBody(req, holidaySettingsSchema));
});
