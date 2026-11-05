import { api, parseBody } from "@/lib/api";
import { getTicketSettings, ticketSettingsSchema, updateTicketSettings } from "@/modules/tickets/settings";

export const GET = api({ permission: "automation.manage" }, async ({ ctx }) => getTicketSettings(ctx));

export const PATCH = api({ permission: "automation.manage" }, async ({ req, ctx }) => updateTicketSettings(ctx, await parseBody(req, ticketSettingsSchema)));
