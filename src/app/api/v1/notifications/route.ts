import { z } from "zod";
import { api, parseBody } from "@/lib/api";
import { listNotifications, markNotificationsRead } from "@/modules/notifications/service";

export const GET = api({}, ({ ctx }) => listNotifications(ctx));

/** Markiert einzelne (`ids`) oder alle Benachrichtigungen als gelesen. */
export const POST = api({}, async ({ req, ctx }) => {
  const { ids } = await parseBody(req, z.object({ ids: z.array(z.string()).max(200).optional() }));
  await markNotificationsRead(ctx, ids);
});
