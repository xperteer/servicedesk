import { api, parseBody } from "@/lib/api";
import { createMaintenance } from "@/modules/monitoring/admin";
import { createMaintenanceSchema } from "@/modules/monitoring/schemas";

/** Wartungsfenster für einen Kunden (ohne `checkId`) oder eine Prüfung: keine Tickets und Benachrichtigungen. */
export const POST = api({ permission: "monitoring.manage" }, async ({ req, ctx }) => Response.json(await createMaintenance(ctx, await parseBody(req, createMaintenanceSchema)), { status: 201 }));
