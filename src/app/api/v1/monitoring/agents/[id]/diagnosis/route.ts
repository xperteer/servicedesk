import { api } from "@/lib/api";
import { requestDiagnosis } from "@/modules/monitoring/diagnosis";

/** „Aktualisieren“: neue Systemdiagnose beim Agenten anfordern (er liefert sie mit dem nächsten Kontakt). */
export const POST = api<{ id: string }>({ permission: "ticket.write" }, ({ ctx, params }) => requestDiagnosis(ctx, params.id));
