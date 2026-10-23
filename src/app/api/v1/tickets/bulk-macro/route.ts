import { api, parseBody } from "@/lib/api";
import { bulkApplyMacro } from "@/modules/automation/macros";
import { bulkMacroSchema } from "@/modules/automation/schemas";

/** Makro auf mehrere Tickets anwenden (nur Feldänderungen; Texte nur im einzelnen Ticket). */
export const POST = api({ permission: "ticket.write" }, async ({ req, ctx }) => bulkApplyMacro(ctx, await parseBody(req, bulkMacroSchema)));
