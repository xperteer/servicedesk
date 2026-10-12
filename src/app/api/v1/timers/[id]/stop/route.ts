import { api, parseBody } from "@/lib/api";
import { stopTimerSchema } from "@/modules/time/schemas";
import { stopTimer } from "@/modules/time/service";

/** Stoppt den Timer und bucht die vom Mitarbeiter bestätigte Zeit. */
export const POST = api<{ id: string }>({ permission: "time.write" }, async ({ req, ctx, params }) => stopTimer(ctx, params.id, await parseBody(req, stopTimerSchema)));
