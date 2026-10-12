import { api, parseBody } from "@/lib/api";
import { updateContactSchema } from "@/modules/organizations/schemas";
import { updateContact } from "@/modules/organizations/service";

export const PATCH = api<{ id: string }>({ permission: "customer.write" }, async ({ req, ctx, params }) => updateContact(ctx, params.id, await parseBody(req, updateContactSchema)));
