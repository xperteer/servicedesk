import { api, parseBody } from "@/lib/api";
import { slaPolicySchema } from "@/modules/catalog/schemas";
import { listSlaPolicies, saveSlaPolicy } from "@/modules/catalog/service";

export const GET = api({ permission: "catalog.manage" }, ({ ctx }) => listSlaPolicies(ctx));

export const POST = api({ permission: "catalog.manage" }, async ({ req, ctx }) => Response.json(await saveSlaPolicy(ctx, null, await parseBody(req, slaPolicySchema)), { status: 201 }));
