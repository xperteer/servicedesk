import { api, readFormDataLimited } from "@/lib/api";
import { env } from "@/lib/env";
import { AppError, ValidationError } from "@/lib/errors";
import { uploadAttachment } from "@/modules/attachments/service";

/** Upload als multipart/form-data mit den Feldern `file`, `ticketId` und optional `commentId`. */
export const POST = api({ permission: "ticket.write" }, async ({ req, ctx }) => {
  const maxBytes = env().MAX_UPLOAD_MB * 1024 * 1024;
  // Harte Obergrenze beim Lesen (Datei plus Formularrahmen) – greift auch ohne Content-Length.
  const form = await readFormDataLimited(req, maxBytes + 1024 * 1024);
  const file = form.get("file");
  const ticketId = form.get("ticketId");
  const commentId = form.get("commentId");
  if (!(file instanceof File) || typeof ticketId !== "string" || !ticketId) throw new ValidationError("Die Felder „file“ und „ticketId“ sind erforderlich.");
  if (file.size > maxBytes) throw new AppError("too_large", `Die Datei ist größer als ${env().MAX_UPLOAD_MB} MB.`, 413);

  const uploaded = await uploadAttachment(ctx, {
    ticketRef: ticketId,
    commentId: typeof commentId === "string" && commentId ? commentId : null,
    fileName: file.name,
    data: Buffer.from(await file.arrayBuffer()),
  });
  return Response.json(uploaded, { status: 201 });
});
