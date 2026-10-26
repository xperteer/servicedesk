import { api } from "@/lib/api";
import { inviteUser } from "@/modules/invitations/service";

/** Einladung per E-Mail an einen Mitarbeiter (Adresse des ServiceDesk, Anmeldung mit Microsoft). */
export const POST = api<{ id: string }>({ permission: "user.manage" }, ({ ctx, params }) => inviteUser(ctx, params.id));
