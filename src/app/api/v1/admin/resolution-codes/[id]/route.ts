import { api, parseBody } from "@/lib/api";
import { updateResolutionCode, updateResolutionCodeSchema } from "@/modules/tickets/resolution";

export const PATCH = api<{ id: string }>({ permission: "catalog.manage" }, async ({ req, ctx, params }) => updateResolutionCode(ctx, params.id, await parseBody(req, updateResolutionCodeSchema)));
