import { api, parseBody } from "@/lib/api";
import { serviceTypeSchema } from "@/modules/catalog/schemas";
import { createServiceType, listServiceTypes } from "@/modules/catalog/service";

export const GET = api({ permission: "catalog.manage" }, ({ ctx }) => listServiceTypes(ctx));

export const POST = api({ permission: "catalog.manage" }, async ({ req, ctx }) => Response.json(await createServiceType(ctx, await parseBody(req, serviceTypeSchema)), { status: 201 }));
