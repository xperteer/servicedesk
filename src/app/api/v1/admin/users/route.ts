import { api, parseBody } from "@/lib/api";
import { createUserSchema } from "@/modules/catalog/schemas";
import { createUser, listUsers } from "@/modules/users/service";

export const GET = api({ permission: "user.manage" }, ({ ctx }) => listUsers(ctx));

export const POST = api({ permission: "user.manage" }, async ({ req, ctx }) => Response.json(await createUser(ctx, await parseBody(req, createUserSchema)), { status: 201 }));
