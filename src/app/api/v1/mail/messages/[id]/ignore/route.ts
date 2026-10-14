import { api, parseBody } from "@/lib/api";
import { ignoreMailSchema } from "@/modules/mail/schemas";
import { ignoreMailMessage } from "@/modules/mail/triage";

/** Sortiert eine nicht zugeordnete E-Mail aus (z. B. Werbung). Anfragetext: `{}` oder `{ "reason": "…" }`. */
export const POST = api<{ id: string }>({ permission: "ticket.write" }, async ({ req, ctx, params }) => ignoreMailMessage(ctx, params.id, await parseBody(req, ignoreMailSchema)));
