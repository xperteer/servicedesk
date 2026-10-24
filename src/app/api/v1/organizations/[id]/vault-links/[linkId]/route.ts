import { api, parseBody } from "@/lib/api";
import { updateVaultLinkSchema } from "@/modules/vault/schemas";
import { deleteVaultLink, updateVaultLink } from "@/modules/vault/service";

export const PATCH = api<{ id: string; linkId: string }>({ permission: "customer.write" }, async ({ req, ctx, params }) => updateVaultLink(ctx, params.id, params.linkId, await parseBody(req, updateVaultLinkSchema)));
export const DELETE = api<{ id: string; linkId: string }>({ permission: "customer.write" }, ({ ctx, params }) => deleteVaultLink(ctx, params.id, params.linkId));
