import { api } from "@/lib/api";
import { searchOrganizationLogo } from "@/modules/logos/service";

type P = { id: string };

/** „Logo neu suchen“: sucht sofort auf der Website der Kundendomain und meldet das Ergebnis (`found`, `reason`). */
export const POST = api<P>({ permission: "customer.write" }, ({ ctx, params }) => searchOrganizationLogo(ctx, params.id));
