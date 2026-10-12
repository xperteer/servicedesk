import { api, parseBody } from "@/lib/api";
import { updateOrganizationSchema } from "@/modules/organizations/schemas";
import { getOrganization, updateOrganization } from "@/modules/organizations/service";

type P = { id: string };

export const GET = api<P>({ permission: "customer.read" }, ({ ctx, params }) => getOrganization(ctx, params.id));

export const PATCH = api<P>({ permission: "customer.write" }, async ({ req, ctx, params }) => updateOrganization(ctx, params.id, await parseBody(req, updateOrganizationSchema)));
