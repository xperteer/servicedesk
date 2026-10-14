import { api } from "@/lib/api";
import { getMailMessage } from "@/modules/mail/triage";

/** Einzelne E-Mail mit vollständigem, bereinigtem Inhalt („Original anzeigen“). */
export const GET = api<{ id: string }>({ permission: "ticket.read" }, ({ ctx, params }) => getMailMessage(ctx, params.id));
