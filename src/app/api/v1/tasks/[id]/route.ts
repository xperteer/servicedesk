import { api, parseBody } from "@/lib/api";
import { deleteTask, updateTask, updateTaskSchema } from "@/modules/tickets/tasks";

/** Aufgabe abhaken, umbenennen, zuweisen, Fälligkeit setzen. */
export const PATCH = api<{ id: string }>({ permission: "ticket.write" }, async ({ req, ctx, params }) => updateTask(ctx, params.id, await parseBody(req, updateTaskSchema)));

export const DELETE = api<{ id: string }>({ permission: "ticket.write" }, ({ ctx, params }) => deleteTask(ctx, params.id));
