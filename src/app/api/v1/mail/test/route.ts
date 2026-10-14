import { api } from "@/lib/api";
import { testMailConnection } from "@/modules/mail/admin";

/** Verbindungstest gegen Microsoft Graph (echte Aufrufe; es wird nichts gesendet). */
export const POST = api({ permission: "mail.manage" }, ({ ctx }) => testMailConnection(ctx));
