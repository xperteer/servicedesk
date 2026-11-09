import { api } from "@/lib/api";
import { suggestTasks } from "@/modules/tickets/tasks";

/** „Aufgaben vorschlagen“ (KI) – nur ein Vorschlag; übernommen wird über POST …/tasks mit den angehakten Schritten. */
export const POST = api<{ id: string }>({ permission: "ticket.write" }, ({ ctx, params }) => suggestTasks(ctx, params.id));
