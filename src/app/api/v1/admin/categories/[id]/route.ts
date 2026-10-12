import { api, parseBody } from "@/lib/api";
import { updateCategorySchema } from "@/modules/catalog/schemas";
import { updateCategory } from "@/modules/catalog/service";

export const PATCH = api<{ id: string }>({ permission: "catalog.manage" }, async ({ req, ctx, params }) => updateCategory(ctx, params.id, await parseBody(req, updateCategorySchema)));
