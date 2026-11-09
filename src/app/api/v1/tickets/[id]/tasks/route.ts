import { api, parseBody } from "@/lib/api";
import { addTasks, addTasksSchema, listTasks } from "@/modules/tickets/tasks";

/** Aufgaben (Checkliste) eines Tickets – intern. */
export const GET = api<{ id: string }>({ permission: "ticket.read" }, ({ ctx, params }) => listTasks(ctx, params.id));

export const POST = api<{ id: string }>({ permission: "ticket.write" }, async ({ req, ctx, params }) => Response.json(await addTasks(ctx, params.id, await parseBody(req, addTasksSchema)), { status: 201 }));
