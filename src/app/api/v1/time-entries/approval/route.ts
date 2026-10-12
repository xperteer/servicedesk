import { z } from "zod";
import { api, parseBody } from "@/lib/api";
import { entryIdsSchema } from "@/modules/time/schemas";
import { setApproval } from "@/modules/time/service";

/** Freigabe (`approve: true`) oder Rücknahme der Freigabe (`approve: false`). */
export const POST = api({ permission: "time.write" }, async ({ req, ctx }) => {
  const { ids, approve } = await parseBody(req, entryIdsSchema.extend({ approve: z.boolean() }));
  return setApproval(ctx, ids, approve);
});
