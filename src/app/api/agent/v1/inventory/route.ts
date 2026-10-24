import { agentApi, parseAgentBody } from "@/lib/api";
import { ingestInventory } from "@/modules/monitoring/agent-api";
import { inventorySchema } from "@/modules/monitoring/schemas";

export const dynamic = "force-dynamic";

/** Systemdiagnose des Agenten (Betriebssystem, Laufwerke, relevante Dienste, SAP-/SQL-/HANA-Komponenten). */
export const POST = agentApi(async ({ req, agent, ip }) => ingestInventory(agent, await parseAgentBody(req, inventorySchema), ip));
