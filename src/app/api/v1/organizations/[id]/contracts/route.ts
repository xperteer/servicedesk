import { api, parseBody } from "@/lib/api";
import { createContract } from "@/modules/contracts/service";
import { contractSchema } from "@/modules/organizations/schemas";

export const POST = api<{ id: string }>({ permission: "contract.write" }, async ({ req, ctx, params }) =>
  Response.json(await createContract(ctx, params.id, await parseBody(req, contractSchema)), { status: 201 }),
);
