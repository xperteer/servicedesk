import { api, parseBody } from "@/lib/api";
import { createMacro, listMacros } from "@/modules/automation/macros";
import { macroSchema } from "@/modules/automation/schemas";

/** Eigene und geteilte Makros; `?all=1` auch ausgeschaltete (Verwaltung der Makros). */
export const GET = api({ permission: "ticket.write" }, ({ req, ctx }) => listMacros(ctx, { includeInactive: req.nextUrl.searchParams.get("all") === "1" }));

export const POST = api({ permission: "ticket.write" }, async ({ req, ctx }) => Response.json(await createMacro(ctx, await parseBody(req, macroSchema)), { status: 201 }));
