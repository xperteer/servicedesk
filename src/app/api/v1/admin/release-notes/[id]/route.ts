import { api, parseBody } from "@/lib/api";
import { releaseNoteInputSchema } from "@/modules/releasenotes/model";
import { deleteReleaseNote, updateReleaseNote } from "@/modules/releasenotes/service";

export const PUT = api<{ id: string }>({ permission: "releasenotes.manage" }, async ({ req, ctx, params }) => updateReleaseNote(ctx, params.id, await parseBody(req, releaseNoteInputSchema)));

/** Nur Entwürfe lassen sich löschen; veröffentlichte zuerst zurücksetzen. */
export const DELETE = api<{ id: string }>({ permission: "releasenotes.manage" }, ({ ctx, params }) => deleteReleaseNote(ctx, params.id));
