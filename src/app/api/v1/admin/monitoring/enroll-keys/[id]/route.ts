import { api } from "@/lib/api";
import { revokeEnrollKey } from "@/modules/monitoring/admin";

/** Einrichtungsschlüssel widerrufen. Bereits eingerichtete Agenten laufen weiter. */
export const DELETE = api<{ id: string }>({ permission: "monitoring.manage" }, async ({ ctx, params }) => {
  await revokeEnrollKey(ctx, params.id);
  return new Response(null, { status: 204 });
});
