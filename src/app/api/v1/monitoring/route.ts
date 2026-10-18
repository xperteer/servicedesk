import { api, parseQuery } from "@/lib/api";
import { overviewQuerySchema } from "@/modules/monitoring/schemas";
import { monitoringOverview } from "@/modules/monitoring/service";

/** Übersicht: Kunden mit Agenten, Zustand der Prüfungen, Verfügbarkeit (`?problems=1`: nur Störungen, `?organizationId=`). */
export const GET = api({ permission: "customer.read" }, ({ req, ctx }) => monitoringOverview(ctx, parseQuery(req, overviewQuerySchema)));
