import { api } from "@/lib/api";
import { getOrganizationDiagnosis } from "@/modules/monitoring/diagnosis";

/** Systemdiagnose der Agenten eines Kunden (Betriebssystem, Laufwerke, Dienste, SAP-/SQL-/HANA-Komponenten). */
export const GET = api<{ id: string }>({ permission: "customer.read" }, ({ ctx, params }) => getOrganizationDiagnosis(ctx, params.id));
