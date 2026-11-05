import { api, parseBody } from "@/lib/api";
import { createResolutionCode, listResolutionCodes, resolutionCodeSchema, resolutionSettingsSchema, updateResolutionSettings } from "@/modules/tickets/resolution";

/** Lösungsarten und Pflicht beim Lösen (Verwaltung → Lösungsarten). */
export const GET = api({ permission: "catalog.manage" }, ({ ctx }) => listResolutionCodes(ctx));

export const POST = api({ permission: "catalog.manage" }, async ({ req, ctx }) => Response.json(await createResolutionCode(ctx, await parseBody(req, resolutionCodeSchema)), { status: 201 }));

/** Pflicht beim Lösen: OFF | CODE | BOTH. */
export const PUT = api({ permission: "catalog.manage" }, async ({ req, ctx }) => updateResolutionSettings(ctx, await parseBody(req, resolutionSettingsSchema)));
