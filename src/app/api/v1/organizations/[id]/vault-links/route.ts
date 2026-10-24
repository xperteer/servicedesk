import { api, parseBody } from "@/lib/api";
import { vaultLinkSchema } from "@/modules/vault/schemas";
import { createVaultLink, listVaultLinks } from "@/modules/vault/service";

/** Verweise auf Zugangsdaten des Kunden in Keeper (nur Links, nie Passwörter). */
export const GET = api<{ id: string }>({ permission: "customer.read" }, ({ ctx, params }) => listVaultLinks(ctx, params.id));
export const POST = api<{ id: string }>({ permission: "customer.write" }, async ({ req, ctx, params }) => createVaultLink(ctx, params.id, await parseBody(req, vaultLinkSchema)));
