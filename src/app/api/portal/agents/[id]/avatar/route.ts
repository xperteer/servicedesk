import { z } from "zod";
import { portalApi } from "@/modules/portal/api";
import { portalAvatarFile } from "@/modules/users/avatar";

/** Profilbild eines Mitarbeiters für das Kundenportal – nur, wenn er dem eigenen Kunden geantwortet hat. */
export const GET = portalApi<{ id: string }>(async ({ ctx, params }) => {
  const userId = z.string().min(1).max(64).parse(params.id);
  const file = await portalAvatarFile(ctx.contact.organizationId, userId);
  return new Response(file.stream, {
    headers: {
      "content-type": file.mimeType,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cross-origin-resource-policy": "same-origin",
      "cache-control": "private, max-age=3600",
    },
  });
});
