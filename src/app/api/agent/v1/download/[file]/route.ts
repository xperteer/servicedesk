import type { NextRequest } from "next/server";
import { clientIp, errorResponse, requestIdOf } from "@/lib/api";
import { AppError, NotFoundError } from "@/lib/errors";
import { RateLimiter } from "@/lib/rate-limit";
import { loadAgentManifest, readAgentFile, resolveAgentDownload } from "@/modules/monitoring/agent-files";

export const dynamic = "force-dynamic";

/** Je Adresse höchstens so viele Downloads in zehn Minuten (die Datei ist rund 7 MB groß). */
const downloads = new RateLimiter(30, 10 * 60_000);

/**
 * Programmdatei des Monitoring-Agenten: für die Einrichtung (auch als persönlicher Download
 * „xperteer-agent--<Server>--<Schlüssel>.exe“) und für die automatische Aktualisierung. Ohne Anmeldung – die Datei
 * ist nicht geheim; ihre Echtheit prüft der Agent über die SHA-256-Prüfsumme aus seiner Prüfliste.
 */
export async function GET(req: NextRequest, route: { params: Promise<{ file: string }> }): Promise<Response> {
  const requestId = requestIdOf(req);
  try {
    if (!downloads.take(clientIp(req) ?? "?")) throw new AppError("rate_limited", "Zu viele Downloads. Bitte später erneut versuchen.", 429);
    const manifest = await loadAgentManifest();
    const resolved = resolveAgentDownload(manifest, (await route.params).file);
    const data = manifest && resolved ? await readAgentFile(manifest, resolved.file) : null;
    if (!resolved || !data) throw new NotFoundError("Datei");
    return new Response(new Uint8Array(data), {
      headers: {
        "content-type": "application/octet-stream",
        "content-length": String(data.length),
        "content-disposition": `attachment; filename="${resolved.downloadName}"`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "x-request-id": requestId,
      },
    });
  } catch (err) {
    return errorResponse(err, requestId);
  }
}
