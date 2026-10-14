import { api } from "@/lib/api";
import { getTicketAnalysis, requestAnalysis } from "@/modules/ai/analysis";

type P = { id: string };

/** Neueste KI-Analyse des Tickets und ob jetzt analysiert werden darf (sonst mit Begründung). */
export const GET = api<P>({ permission: "ticket.read" }, ({ ctx, params }) => getTicketAnalysis(ctx, params.id));

/** „Analyse ausführen“: legt eine neue Version an; der Worker führt sie aus. */
export const POST = api<P>({ permission: "ticket.write" }, ({ ctx, params }) => requestAnalysis(ctx, params.id));
