import { api, parseBody } from "@/lib/api";
import { updateServiceTypeSchema } from "@/modules/catalog/schemas";
import { updateServiceType } from "@/modules/catalog/service";

export const PATCH = api<{ id: string }>({ permission: "catalog.manage" }, async ({ req, ctx, params }) => updateServiceType(ctx, params.id, await parseBody(req, updateServiceTypeSchema)));
