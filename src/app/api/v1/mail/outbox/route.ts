import { api, parseQuery } from "@/lib/api";
import { listOutboundMessages } from "@/modules/mail/outbound";
import { listOutboxQuerySchema } from "@/modules/mail/schemas";

/** Ausgehende E-Mails im eigenen Kundenumfang (`status` = FAILED, QUEUED, SENDING oder SENT; Standard FAILED). */
export const GET = api({ permission: "ticket.read" }, ({ req, ctx }) => listOutboundMessages(ctx, parseQuery(req, listOutboxQuerySchema)));
