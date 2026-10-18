import { api } from "@/lib/api";
import { deleteMaintenance } from "@/modules/monitoring/admin";

export const DELETE = api<{ id: string }>({ permission: "monitoring.manage" }, ({ ctx, params }) => deleteMaintenance(ctx, params.id));
