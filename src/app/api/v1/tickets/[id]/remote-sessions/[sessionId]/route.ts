import { api, parseBody } from "@/lib/api";
import { updateRemoteSessionSchema } from "@/modules/teamviewer/schemas";
import { updateRemoteSession } from "@/modules/teamviewer/service";

/** Servicefall beenden (`close: true`) bzw. Link im Kundenportal ein- oder ausblenden (`showInPortal`). */
export const PATCH = api<{ id: string; sessionId: string }>({ permission: "ticket.write" }, async ({ req, ctx, params }) => updateRemoteSession(ctx, params.id, params.sessionId, await parseBody(req, updateRemoteSessionSchema)));
