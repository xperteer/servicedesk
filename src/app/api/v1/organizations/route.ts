import { api, parseBody, parseQuery } from "@/lib/api";
import { listOrganizationsQuerySchema, organizationSchema } from "@/modules/organizations/schemas";
import { createOrganization, listOrganizations } from "@/modules/organizations/service";

export const GET = api({ permission: "customer.read" }, ({ req, ctx }) => listOrganizations(ctx, parseQuery(req, listOrganizationsQuerySchema)));

export const POST = api({ permission: "customer.write" }, async ({ req, ctx }) => Response.json(await createOrganization(ctx, await parseBody(req, organizationSchema)), { status: 201 }));
