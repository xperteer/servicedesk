import { api, parseBody } from "@/lib/api";
import { categorySchema } from "@/modules/catalog/schemas";
import { createCategory, listCategories } from "@/modules/catalog/service";

export const GET = api({ permission: "catalog.manage" }, ({ ctx }) => listCategories(ctx));

export const POST = api({ permission: "catalog.manage" }, async ({ req, ctx }) => Response.json(await createCategory(ctx, await parseBody(req, categorySchema)), { status: 201 }));
