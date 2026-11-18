import { api } from "@/lib/api";
import { refreshMailMessage } from "@/modules/mail/triage";

/** Lädt die Darstellung einer bereits übernommenen E-Mail neu aus dem Postfach (z. B. farbigen Text; ohne Anfragetext). */
export const POST = api<{ id: string }>({ permission: "ticket.write" }, async ({ ctx, params }) => Response.json(await refreshMailMessage(ctx, params.id)));
