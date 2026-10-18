import { api, parseBody } from "@/lib/api";
import { createCheck } from "@/modules/monitoring/admin";
import { createCheckSchema } from "@/modules/monitoring/schemas";

/** Prüfung für einen Agenten anlegen; die Parameter werden je Prüfart geprüft. */
export const POST = api({ permission: "monitoring.manage" }, async ({ req, ctx }) => Response.json(await createCheck(ctx, await parseBody(req, createCheckSchema)), { status: 201 }));
