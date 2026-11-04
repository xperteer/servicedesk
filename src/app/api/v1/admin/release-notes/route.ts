import { api, parseBody } from "@/lib/api";
import { releaseNoteInputSchema } from "@/modules/releasenotes/model";
import { createReleaseNote, listReleaseNotes } from "@/modules/releasenotes/service";

/** Versionshinweise der Verwaltung (Entwürfe und veröffentlichte). */
export const GET = api({ permission: "releasenotes.manage" }, ({ ctx }) => listReleaseNotes(ctx));

export const POST = api({ permission: "releasenotes.manage" }, async ({ req, ctx }) => Response.json(await createReleaseNote(ctx, await parseBody(req, releaseNoteInputSchema)), { status: 201 }));
