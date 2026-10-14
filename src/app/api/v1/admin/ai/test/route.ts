import { api, parseBody } from "@/lib/api";
import { testAiConnection } from "@/modules/ai/admin";
import { aiTestSchema } from "@/modules/ai/schemas";

/** Verbindungstest mit einem kleinstmöglichen echten Aufruf (feste Testzeichenkette, keine Kundendaten). */
export const POST = api({ permission: "ai.manage" }, async ({ req, ctx }) => testAiConnection(ctx, (await parseBody(req, aiTestSchema)).target));
