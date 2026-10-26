import { api } from "@/lib/api";
import { invitePortalContact } from "@/modules/invitations/service";

/** Einladung zum Kundenportal per E-Mail (mit Anmeldelink, 7 Tage gültig). */
export const POST = api<{ id: string }>({ permission: "customer.write" }, ({ ctx, params }) => invitePortalContact(ctx, params.id));
