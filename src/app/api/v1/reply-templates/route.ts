import { api } from "@/lib/api";
import { listActiveReplyTemplates } from "@/modules/mail/templates";

/** Aktive Antwortvorlagen für den Editor – für alle angemeldeten Benutzer. */
export const GET = api({}, ({ ctx }) => listActiveReplyTemplates(ctx));
