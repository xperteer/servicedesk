import { api, parseBody, parseQuery } from "@/lib/api";
import { createTimeEntrySchema, listTimeEntriesQuerySchema } from "@/modules/time/schemas";
import { createTimeEntry, listTimeEntries } from "@/modules/time/service";

export const GET = api({ permission: "time.read" }, ({ req, ctx }) => listTimeEntries(ctx, parseQuery(req, listTimeEntriesQuerySchema)));

export const POST = api({ permission: "time.write" }, async ({ req, ctx }) => Response.json(await createTimeEntry(ctx, await parseBody(req, createTimeEntrySchema)), { status: 201 }));
