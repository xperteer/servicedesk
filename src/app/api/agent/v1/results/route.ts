import { agentApi, parseAgentBody } from "@/lib/api";
import { ingestResults } from "@/modules/monitoring/agent-api";
import { resultsSchema } from "@/modules/monitoring/schemas";

export const dynamic = "force-dynamic";

/** Ergebnisse und Lebenszeichen (auch ohne Ergebnisse). Ergebnisse zu fremden Prüfungen werden verworfen (`rejected`). */
export const POST = agentApi(async ({ req, agent, ip }) => ingestResults(agent, await parseAgentBody(req, resultsSchema), ip));
