import { api } from "@/lib/api";
import { getMonitorCheck } from "@/modules/monitoring/service";

/** Eine Prüfung mit Ergebnissen der letzten 24 Stunden, Ausfällen und Tagesverfügbarkeit. */
export const GET = api<{ id: string }>({ permission: "customer.read" }, ({ ctx, params }) => getMonitorCheck(ctx, params.id));
