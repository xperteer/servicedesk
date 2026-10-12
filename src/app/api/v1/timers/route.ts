import { z } from "zod";
import { api, parseBody } from "@/lib/api";
import { listTimers, startTimer } from "@/modules/time/service";

export const GET = api({ permission: "time.read" }, ({ ctx }) => listTimers(ctx));

/** Startet den Timer für ein Ticket oder setzt ihn fort. */
export const POST = api({ permission: "time.write" }, async ({ req, ctx }) => {
  const { ticketId } = await parseBody(req, z.object({ ticketId: z.string().min(1).max(64) }));
  return startTimer(ctx, ticketId);
});
