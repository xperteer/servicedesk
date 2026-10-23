import { api, parseBody } from "@/lib/api";
import { notificationSettingsSchema } from "@/modules/notifications/preferences";
import { getNotificationSettings, updateNotificationSettings } from "@/modules/notifications/service";

/** Eigene Einstellungen: Kanäle je Benachrichtigungsart, Ruhezeit, registrierte Geräte, verfügbare Kanäle. */
export const GET = api({}, ({ ctx }) => getNotificationSettings(ctx));

export const PUT = api({}, async ({ req, ctx }) => {
  await updateNotificationSettings(ctx, await parseBody(req, notificationSettingsSchema));
  return getNotificationSettings(ctx);
});
