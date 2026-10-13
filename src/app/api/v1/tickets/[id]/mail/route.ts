import { api } from "@/lib/api";
import { getTicketMailInfo } from "@/modules/mail/compose";

/** Angaben für den Antwort-Editor: Empfängervorschläge, CC, Signatur- und Betreffvorschau. `id` darf die Ticketnummer sein. */
export const GET = api<{ id: string }>({ permission: "ticket.read" }, ({ ctx, params }) => getTicketMailInfo(ctx, params.id));
