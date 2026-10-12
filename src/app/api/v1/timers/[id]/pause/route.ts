import { api } from "@/lib/api";
import { pauseTimer } from "@/modules/time/service";

export const POST = api<{ id: string }>({ permission: "time.write" }, ({ ctx, params }) => pauseTimer(ctx, params.id));
