import { api } from "@/lib/api";
import { avatarFile } from "@/modules/users/avatar";

type P = { id: string };

/** Profilbild eines Mitarbeiters für die Oberfläche. Nur Bilder mit Prüfsumme in der Adresse werden lange zwischengespeichert. */
export const GET = api<P>({ permission: "ticket.read" }, async ({ req, params }) => {
  const file = await avatarFile(params.id);
  const etag = `"${file.sha256.slice(0, 32)}"`;
  const headers: Record<string, string> = {
    "content-type": file.mimeType,
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
    "cross-origin-resource-policy": "same-origin",
    etag,
    "cache-control": req.nextUrl.searchParams.get("v") === file.sha256.slice(0, 16) ? "private, max-age=604800, immutable" : "private, no-cache",
  };
  if (req.headers.get("if-none-match") === etag) {
    await file.stream.cancel().catch(() => undefined);
    return new Response(null, { status: 304, headers });
  }
  return new Response(file.stream, { headers });
});
