import { api, readFormDataLimited } from "@/lib/api";
import { AppError, ValidationError } from "@/lib/errors";
import { requireUser } from "@/modules/auth/permissions";
import { MAX_AVATAR_BYTES, removeAvatar, uploadAvatar } from "@/modules/users/avatar";

/** Eigenes Profilbild hochladen (multipart/form-data, Feld `file`). */
export const POST = api({}, async ({ req, ctx }) => {
  const user = requireUser(ctx);
  const form = await readFormDataLimited(req, MAX_AVATAR_BYTES + 64 * 1024).catch((err: unknown) => {
    throw err instanceof AppError && err.code === "too_large" ? new AppError("too_large", `Das Profilbild darf höchstens ${MAX_AVATAR_BYTES / 1024} KB groß sein.`, 413) : err;
  });
  const file = form.get("file");
  if (!(file instanceof File)) throw new ValidationError("Keine Datei übermittelt.");
  if (file.size > MAX_AVATAR_BYTES) throw new AppError("too_large", `Das Profilbild darf höchstens ${MAX_AVATAR_BYTES / 1024} KB groß sein.`, 413);
  const { sha256 } = await uploadAvatar(ctx, user.id, Buffer.from(await file.arrayBuffer()));
  return { ok: true, sha256 };
});

/** Eigenes Profilbild entfernen. */
export const DELETE = api({}, async ({ ctx }) => {
  const user = requireUser(ctx);
  await removeAvatar(ctx, user.id);
  return { ok: true };
});
