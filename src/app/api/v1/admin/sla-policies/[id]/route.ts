import { api, parseBody } from "@/lib/api";
import { slaPolicySchema } from "@/modules/catalog/schemas";
import { deleteSlaPolicy, saveSlaPolicy } from "@/modules/catalog/service";

type P = { id: string };

export const PUT = api<P>({ permission: "catalog.manage" }, async ({ req, ctx, params }) => saveSlaPolicy(ctx, params.id, await parseBody(req, slaPolicySchema)));

export const DELETE = api<P>({ permission: "catalog.manage" }, ({ ctx, params }) => deleteSlaPolicy(ctx, params.id));
