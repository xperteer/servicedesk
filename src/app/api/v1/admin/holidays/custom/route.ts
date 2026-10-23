import { api, parseBody } from "@/lib/api";
import { customHolidaySchema } from "@/modules/tickets/holiday-schemas";
import { addCustomHoliday } from "@/modules/tickets/holiday-service";

/** Eigener freier Tag (ganztägig, optional jährlich). */
export const POST = api({ permission: "catalog.manage" }, async ({ req, ctx }) => Response.json(await addCustomHoliday(ctx, await parseBody(req, customHolidaySchema)), { status: 201 }));
