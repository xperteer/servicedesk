import { api } from "@/lib/api";
import { deletePendingAttachment, getAttachmentFile, INLINE_MIME_TYPES } from "@/modules/attachments/service";

type P = { id: string };

/**
 * Liefert einen Anhang aus. Standard ist Download; nur unkritische Bildtypen dürfen mit `?inline=1`
 * direkt angezeigt werden. Eine strikte CSP verhindert, dass ausgelieferte Inhalte Skripte ausführen.
 */
export const GET = api<P>({ permission: "ticket.read" }, async ({ req, ctx, params }) => {
  const { attachment, stream } = await getAttachmentFile(ctx, params.id);
  const inline = req.nextUrl.searchParams.get("inline") === "1" && INLINE_MIME_TYPES.has(attachment.mimeType);
  return new Response(stream, {
    headers: {
      "content-type": inline ? attachment.mimeType : "application/octet-stream",
      "content-length": String(attachment.sizeBytes),
      "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(attachment.fileName)}`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cache-control": "private, no-store",
    },
  });
});

export const DELETE = api<P>({ permission: "ticket.write" }, ({ ctx, params }) => deletePendingAttachment(ctx, params.id));
