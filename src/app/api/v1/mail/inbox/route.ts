import { api, parseQuery } from "@/lib/api";
import { listInboxQuerySchema } from "@/modules/mail/schemas";
import { listTriageMessages } from "@/modules/mail/triage";

/** Zuordnungsliste: eingegangene E-Mails ohne Ticket (`status` = UNASSIGNED, IGNORED oder FAILED). */
export const GET = api({ permission: "ticket.read" }, ({ req, ctx }) => listTriageMessages(ctx, parseQuery(req, listInboxQuerySchema)));
