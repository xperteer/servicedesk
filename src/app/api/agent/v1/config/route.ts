import { agentApi } from "@/lib/api";
import { agentConfig } from "@/modules/monitoring/agent-api";

export const dynamic = "force-dynamic";

/** Prüfliste des Agenten (nur seine eigenen, eingeschalteten Prüfungen). Zählt als Lebenszeichen. */
export const GET = agentApi(({ agent, ip }) => agentConfig(agent, ip));
