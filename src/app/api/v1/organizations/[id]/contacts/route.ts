import { api, parseBody } from "@/lib/api";
import { contactSchema } from "@/modules/organizations/schemas";
import { createContact } from "@/modules/organizations/service";

export const POST = api<{ id: string }>({ permission: "customer.write" }, async ({ req, ctx, params }) =>
  Response.json(await createContact(ctx, params.id, await parseBody(req, contactSchema)), { status: 201 }),
);
