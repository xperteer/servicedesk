import { api, parseBody } from "@/lib/api";
import { deleteMacro, updateMacro } from "@/modules/automation/macros";
import { updateMacroSchema } from "@/modules/automation/schemas";

type P = { id: string };

export const PATCH = api<P>({ permission: "ticket.write" }, async ({ req, ctx, params }) => updateMacro(ctx, params.id, await parseBody(req, updateMacroSchema)));

export const DELETE = api<P>({ permission: "ticket.write" }, ({ ctx, params }) => deleteMacro(ctx, params.id));
