import { api, parseBody } from "@/lib/api";
import { createEnrollKey } from "@/modules/monitoring/admin";
import { createEnrollKeySchema } from "@/modules/monitoring/schemas";

/** Einrichtungsschlüssel für einen Kunden erzeugen. Die Antwort enthält den Schlüssel – nur dieses eine Mal. */
export const POST = api({ permission: "monitoring.manage" }, async ({ req, ctx }) => Response.json(await createEnrollKey(ctx, await parseBody(req, createEnrollKeySchema)), { status: 201 }));
