import { api, parseBody } from "@/lib/api";
import { getMailSettings, updateMailSettings } from "@/modules/mail/admin";
import { mailSettingsSchema } from "@/modules/mail/schemas";

/** Postfach-Einstellungen: Anzeigename und Signatur (Platzhalter {{agent.name}}, {{agent.email}}). */
export const GET = api({ permission: "mail.manage" }, ({ ctx }) => getMailSettings(ctx));

export const PATCH = api({ permission: "mail.manage" }, async ({ req, ctx }) => updateMailSettings(ctx, await parseBody(req, mailSettingsSchema)));
