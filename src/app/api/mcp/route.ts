import type { NextRequest } from "next/server";
import { assertHostAllowed, clientIp, errorResponse, readBodyLimited, requestIdOf } from "@/lib/api";
import { env } from "@/lib/env";
import { ForbiddenError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { handleMcpPayload, RPC } from "@/modules/mcp/server";
import { authenticateMcp, consumeMcpRate } from "@/modules/mcp/tokens";

export const dynamic = "force-dynamic";

/** Obergrenze einer MCP-Anfrage (Werkzeugaufrufe sind klein; die längste Eingabe ist ein Notiztext). */
const MAX_MCP_BYTES = 256 * 1024;

const json = (body: unknown, status = 200, requestId?: string) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...(requestId ? { "x-request-id": requestId } : {}) } });

/**
 * MCP-Zugang für externe KI-Assistenten (docs/MCP.md): `POST /api/mcp` mit `Authorization: Bearer sdm1.…`.
 * Zustandslos (Streamable HTTP ohne Sitzung und ohne SSE): Antwort als JSON, Benachrichtigungen mit 202.
 */
export async function POST(req: NextRequest): Promise<Response> {
  const requestId = requestIdOf(req);
  const started = performance.now();
  let status = 500;
  let tokenId: string | undefined;
  try {
    assertHostAllowed(req);
    // Schutz vor DNS-Rebinding und Aufrufen aus fremden Webseiten: Ein gesendeter Origin muss der eigene sein.
    const origin = req.headers.get("origin");
    if (origin && origin !== new URL(env().APP_URL).origin) throw new ForbiddenError("Anfrage von fremdem Ursprung abgelehnt.");
    const ip = clientIp(req);
    const principal = await authenticateMcp(req.headers.get("authorization"), { requestId, ip });
    tokenId = principal.tokenId;
    await consumeMcpRate(principal.tokenId, ip);

    const body = await readBodyLimited(req, MAX_MCP_BYTES);
    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    } catch {
      status = 400;
      return json({ jsonrpc: "2.0", id: null, error: { code: RPC.parseError, message: "Der Anfragetext ist kein gültiges JSON." } }, 400, requestId);
    }
    const reply = await handleMcpPayload(principal, payload);
    if (reply === null) {
      status = 202;
      return new Response(null, { status: 202, headers: { "x-request-id": requestId } });
    }
    status = 200;
    return json(reply, 200, requestId);
  } catch (err) {
    const res = errorResponse(err, requestId);
    if (res.status === 401) res.headers.set("www-authenticate", 'Bearer realm="xperteer-servicedesk-mcp"');
    status = res.status;
    return res;
  } finally {
    logger.debug({ requestId, path: "/api/mcp", status, tokenId, ms: Math.round(performance.now() - started) }, "mcp");
  }
}

/** Kein Ereignisstrom (SSE) und keine Sitzungen: nur POST. */
function notAllowed(): Response {
  return new Response(null, { status: 405, headers: { allow: "POST" } });
}
export const GET = notAllowed;
export const DELETE = notAllowed;
