import { api } from "@/lib/api";
import { sendTestNotification } from "@/modules/notifications/service";

/** „Testbenachrichtigung senden“ – an alle eigenen Geräte und per E-Mail; zugestellt vom Worker. */
export const POST = api({}, async ({ ctx }) => Response.json(await sendTestNotification(ctx), { status: 202 }));
