import { api, parseBody } from "@/lib/api";
import { createAgent } from "@/modules/monitoring/admin";
import { createAgentSchema } from "@/modules/monitoring/schemas";

/** Agent anlegen. Die Antwort enthält den Einrichtungscode – er wird nur dieses eine Mal ausgeliefert. */
export const POST = api({ permission: "monitoring.manage" }, async ({ req, ctx }) => Response.json(await createAgent(ctx, await parseBody(req, createAgentSchema)), { status: 201 }));
