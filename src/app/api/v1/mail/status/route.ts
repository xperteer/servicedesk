import { api } from "@/lib/api";
import { getMailStatus } from "@/modules/mail/admin";

/** Zustand der E-Mail-Anbindung und Zähler – für alle angemeldeten Benutzer (Zähler im eigenen Kundenumfang). */
export const GET = api({}, ({ ctx }) => getMailStatus(ctx));
