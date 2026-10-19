import { z } from "zod";
import { INLINE_MIME_TYPES } from "@/modules/attachments/service";
import { portalApi } from "@/modules/portal/api";
import { getPortalAttachment } from "@/modules/portal/service";

/**
 * Anhang einer sichtbaren Nachricht. Standard ist Download; nur Rasterbilder dürfen mit `?inline=1` eingebettet
 * angezeigt werden. Eigene, strikte CSP – ausgelieferte Inhalte können keine Skripte ausführen.
 */
export const GET = portalApi<{ id: string }>(async ({ req, ctx, params }) => {
  const { attachment, stream } = await getPortalAttachment(ctx, z.string().min(1).max(64).parse(params.id));
  const inline = req.nextUrl.searchParams.get("inline") === "1" && INLINE_MIME_TYPES.has(attachment.mimeType);
  return new Response(stream, {
    headers: {
      "content-type": inline ? attachment.mimeType : "application/octet-stream",
      "content-length": String(attachment.sizeBytes),
      "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(attachment.fileName)}`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cross-origin-resource-policy": "same-origin",
      "cache-control": "private, no-store",
    },
  });
});
