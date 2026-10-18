import { api, parseBody } from "@/lib/api";
import { getMonitoringAdmin, updateMonitorSettings } from "@/modules/monitoring/admin";
import { monitorSettingsSchema } from "@/modules/monitoring/schemas";

/** Verwaltung → Monitoring: Agenten mit Prüfungen, Wartungsfenster und Vorgaben. */
export const GET = api({ permission: "monitoring.manage" }, ({ ctx }) => getMonitoringAdmin(ctx));

/** Vorgaben: Priorität der Tickets bei Ausfall, Fehlschläge in Folge bis „gestört“. */
export const PATCH = api({ permission: "monitoring.manage" }, async ({ req, ctx }) => updateMonitorSettings(ctx, await parseBody(req, monitorSettingsSchema)));
