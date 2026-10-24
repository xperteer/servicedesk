import { api } from "@/lib/api";
import { getCopilotStatus } from "@/modules/ai/copilot";

/** Copilot: ob „Entwurf mit KI“ jetzt möglich ist (sonst mit Grund) und welche Sprache „automatisch“ wählt. Ruft keinen KI-Anbieter auf. */
export const GET = api<{ id: string }>({ permission: "ticket.read" }, ({ ctx, params }) => getCopilotStatus(ctx, params.id));
