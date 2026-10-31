import { api } from "@/lib/api";
import { revokeApiToken } from "@/modules/mcp/tokens";

/** Token widerrufen – sofort wirksam, nicht umkehrbar. */
export const DELETE = api<{ id: string }>({ permission: "apitoken.manage" }, ({ ctx, params }) => revokeApiToken(ctx, params.id));
