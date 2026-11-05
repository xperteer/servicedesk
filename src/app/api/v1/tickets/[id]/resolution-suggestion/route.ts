import { api } from "@/lib/api";
import { suggestResolution } from "@/modules/tickets/resolution";

/** „Vorschlag mit KI“ für die Lösung (nur ein Vorschlag – gespeichert wird erst, was der Mitarbeiter übernimmt). */
export const POST = api<{ id: string }>({ permission: "ticket.write" }, async ({ ctx, params }) => suggestResolution(ctx, params.id));
