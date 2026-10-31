import { api } from "@/lib/api";
import { testTeamsConnection } from "@/modules/teams/service";

/** Testnachricht in den Teams-Kanal (unabhängig vom Ein-/Ausschalter). */
export const POST = api({ permission: "teams.manage" }, ({ ctx }) => testTeamsConnection(ctx));
