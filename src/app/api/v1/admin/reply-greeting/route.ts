import { api, parseBody } from "@/lib/api";
import { getReplyGreeting, replyGreetingSchema, updateReplyGreeting } from "@/modules/tickets/settings";

/** Anrede in Antworten (Antwortfenster vorbelegen) ein/aus. */
export const GET = api({ permission: "mail.manage" }, ({ ctx }) => getReplyGreeting(ctx));

export const PUT = api({ permission: "mail.manage" }, async ({ req, ctx }) => updateReplyGreeting(ctx, await parseBody(req, replyGreetingSchema)));
