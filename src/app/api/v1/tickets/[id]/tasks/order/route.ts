import { api, parseBody } from "@/lib/api";
import { reorderTasks, reorderTasksSchema } from "@/modules/tickets/tasks";

/** Reihenfolge der Aufgaben (per Ziehen). */
export const PUT = api<{ id: string }>({ permission: "ticket.write" }, async ({ req, ctx, params }) => reorderTasks(ctx, params.id, await parseBody(req, reorderTasksSchema)));
