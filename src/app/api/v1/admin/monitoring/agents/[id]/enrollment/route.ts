import { api } from "@/lib/api";
import { renewEnrollmentCode } from "@/modules/monitoring/admin";

/** Neuer Einrichtungscode (z. B. für eine Neuinstallation) – nur in dieser Antwort sichtbar. */
export const POST = api<{ id: string }>({ permission: "monitoring.manage" }, ({ ctx, params }) => renewEnrollmentCode(ctx, params.id));
