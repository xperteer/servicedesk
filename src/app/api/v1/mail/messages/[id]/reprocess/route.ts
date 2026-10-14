import { api } from "@/lib/api";
import { reprocessMailMessage } from "@/modules/mail/triage";

/** Verarbeitet eine fehlgeschlagene oder aussortierte E-Mail erneut (ohne Anfragetext). */
export const POST = api<{ id: string }>({ permission: "ticket.write" }, ({ ctx, params }) => reprocessMailMessage(ctx, params.id));
