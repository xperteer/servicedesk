import { api, parseBody } from "@/lib/api";
import { exportSchema } from "@/modules/time/schemas";
import { exportBillableEntries, listExportBatches } from "@/modules/time/service";

export const GET = api({ permission: "time.export" }, ({ ctx }) => listExportBatches(ctx));

export const POST = api({ permission: "time.export" }, async ({ req, ctx }) => Response.json(await exportBillableEntries(ctx, await parseBody(req, exportSchema)), { status: 201 }));
