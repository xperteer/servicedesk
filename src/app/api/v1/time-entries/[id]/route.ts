import { api, parseBody } from "@/lib/api";
import { updateTimeEntrySchema } from "@/modules/time/schemas";
import { deleteTimeEntry, updateTimeEntry } from "@/modules/time/service";

type P = { id: string };

export const PATCH = api<P>({ permission: "time.write" }, async ({ req, ctx, params }) => updateTimeEntry(ctx, params.id, await parseBody(req, updateTimeEntrySchema)));

export const DELETE = api<P>({ permission: "time.write" }, ({ ctx, params }) => deleteTimeEntry(ctx, params.id));
