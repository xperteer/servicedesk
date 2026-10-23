import { api, parseBody } from "@/lib/api";
import { applyMacro } from "@/modules/automation/macros";
import { applyMacroSchema } from "@/modules/automation/schemas";

type P = { id: string };

/** Makro anwenden: Feldänderungen (protokolliert) und Text als Entwurf für den Editor – gesendet wird nichts. */
export const POST = api<P>({ permission: "ticket.write" }, async ({ req, ctx, params }) => applyMacro(ctx, params.id, (await parseBody(req, applyMacroSchema)).macroId));
