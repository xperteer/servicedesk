import { api, parseBody } from "@/lib/api";
import { deleteAgent, updateAgent } from "@/modules/monitoring/admin";
import { updateAgentSchema } from "@/modules/monitoring/schemas";

/** Umbenennen, sperren (`isActive: false`) oder entsperren. */
export const PATCH = api<{ id: string }>({ permission: "monitoring.manage" }, async ({ req, ctx, params }) => updateAgent(ctx, params.id, await parseBody(req, updateAgentSchema)));

/** Agent mit allen Prüfungen entfernen; sein Schlüssel ist danach ungültig. */
export const DELETE = api<{ id: string }>({ permission: "monitoring.manage" }, ({ ctx, params }) => deleteAgent(ctx, params.id));
