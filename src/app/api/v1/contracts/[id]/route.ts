import { api, parseBody } from "@/lib/api";
import { updateContract } from "@/modules/contracts/service";
import { contractSchema } from "@/modules/organizations/schemas";

/** Verträge werden vollständig ersetzt (inklusive der Sätze je Leistungsart). */
export const PUT = api<{ id: string }>({ permission: "contract.write" }, async ({ req, ctx, params }) => updateContract(ctx, params.id, await parseBody(req, contractSchema)));
