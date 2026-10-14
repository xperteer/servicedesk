import { api } from "@/lib/api";
import { retryOutboundMail } from "@/modules/mail/outbound";

/** Stellt eine fehlgeschlagene ausgehende E-Mail erneut in den Versand (gleiche Empfänger, gleicher Inhalt; ohne Anfragetext). */
export const POST = api<{ id: string }>({ permission: "ticket.write" }, ({ ctx, params }) => retryOutboundMail(ctx, params.id));
