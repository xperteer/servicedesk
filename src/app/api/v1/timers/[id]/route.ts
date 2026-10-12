import { api } from "@/lib/api";
import { discardTimer } from "@/modules/time/service";

/** Verwirft den Timer ohne Buchung. */
export const DELETE = api<{ id: string }>({ permission: "time.write" }, ({ ctx, params }) => discardTimer(ctx, params.id));
