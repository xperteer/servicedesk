import { api } from "@/lib/api";
import { unsubscribePush } from "@/modules/notifications/service";

export const DELETE = api<{ id: string }>({}, ({ ctx, params }) => unsubscribePush(ctx, params.id));
