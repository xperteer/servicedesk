import { api } from "@/lib/api";
import { listContactsForOrganization } from "@/modules/organizations/service";

/** Ansprechpartner und aktive Verträge eines Kunden für Auswahlfelder. */
export const GET = api<{ id: string }>({ permission: "customer.read" }, ({ ctx, params }) => listContactsForOrganization(ctx, params.id));
