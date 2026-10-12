import { api, parseBody } from "@/lib/api";
import { updateUserSchema } from "@/modules/catalog/schemas";
import { updateUser } from "@/modules/users/service";

export const PATCH = api<{ id: string }>({ permission: "user.manage" }, async ({ req, ctx, params }) => updateUser(ctx, params.id, await parseBody(req, updateUserSchema)));
