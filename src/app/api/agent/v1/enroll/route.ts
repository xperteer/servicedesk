import { parseAgentBody, publicApi } from "@/lib/api";
import { enrollAgent } from "@/modules/monitoring/agent-api";
import { enrollSchema } from "@/modules/monitoring/schemas";

export const dynamic = "force-dynamic";

/**
 * Einrichtung eines Monitoring-Agenten: einmaligen Einrichtungscode gegen den Agent-Schlüssel tauschen.
 * Ohne Sitzung; ungültige, abgelaufene oder verbrauchte Codes: 401, zu viele Fehlversuche je Adresse: 429.
 */
export const POST = publicApi(async ({ req, ip, requestId }) => enrollAgent(await parseAgentBody(req, enrollSchema), { ip, requestId }));
