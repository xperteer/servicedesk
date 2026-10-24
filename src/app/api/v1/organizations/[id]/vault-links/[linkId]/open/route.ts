import { z } from "zod";
import { api, parseBody } from "@/lib/api";
import { openVaultLink } from "@/modules/vault/service";

const openSchema = z.object({ ticketId: z.string().min(1).max(64).nullish() });

/** Öffnen eines Verweises protokollieren (Audit-Log) und die Adresse liefern. */
export const POST = api<{ id: string; linkId: string }>({ permission: "customer.read" }, async ({ req, ctx, params }) => openVaultLink(ctx, params.id, params.linkId, (await parseBody(req, openSchema)).ticketId));
