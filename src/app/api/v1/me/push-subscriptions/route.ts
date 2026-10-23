import { z } from "zod";
import { api, parseBody } from "@/lib/api";
import { subscribePush } from "@/modules/notifications/service";

const subscriptionSchema = z.object({
  endpoint: z.url().max(2000),
  keys: z.object({ p256dh: z.string().min(80).max(100), auth: z.string().min(16).max(30) }),
});

/** Dieses Gerät für Web Push registrieren (Abonnement aus `pushManager.subscribe`). */
export const POST = api({}, async ({ req, ctx }) => Response.json(await subscribePush(ctx, await parseBody(req, subscriptionSchema), req.headers.get("user-agent")), { status: 201 }));
