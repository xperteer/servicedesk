import { api, parseBody } from "@/lib/api";
import { deleteCheck, updateCheck } from "@/modules/monitoring/admin";
import { updateCheckSchema } from "@/modules/monitoring/schemas";

export const PATCH = api<{ id: string }>({ permission: "monitoring.manage" }, async ({ req, ctx, params }) => updateCheck(ctx, params.id, await parseBody(req, updateCheckSchema)));

export const DELETE = api<{ id: string }>({ permission: "monitoring.manage" }, ({ ctx, params }) => deleteCheck(ctx, params.id));
