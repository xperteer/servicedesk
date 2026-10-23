import { api } from "@/lib/api";
import { deleteCustomHoliday } from "@/modules/tickets/holiday-service";

export const DELETE = api<{ id: string }>({ permission: "catalog.manage" }, ({ ctx, params }) => deleteCustomHoliday(ctx, params.id));
