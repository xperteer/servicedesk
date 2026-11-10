import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { ZodError, type z } from "zod";
import type { Ctx } from "@/lib/context";
import { env } from "@/lib/env";
import { AppError, ForbiddenError, NotFoundError, UnauthorizedError, ValidationError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { apiAllowed } from "@/lib/portal-host";
import { assertCan, type Permission } from "@/modules/auth/permissions";
import { ctxFromSession, resolveSession, SESSION_COOKIE } from "@/modules/auth/session";
import { authenticateAgent, consumeAgentRate, type AgentPrincipal } from "@/modules/monitoring/agent-api";

type RouteParams = Record<string, string>;

export type ApiArgs<P extends RouteParams> = { req: NextRequest; ctx: Ctx; params: P };
type AuthedHandler<P extends RouteParams> = (args: ApiArgs<P>) => Promise<unknown>;
type PublicHandler<P extends RouteParams> = (args: { req: NextRequest; params: P; requestId: string; ip?: string }) => Promise<unknown>;
type AgentHandler<P extends RouteParams> = (args: { req: NextRequest; params: P; requestId: string; ip?: string; agent: AgentPrincipal }) => Promise<unknown>;

/** Obergrenze für JSON-Anfragen (das größte Feld, eine Nachricht, ist auf 500.000 Zeichen begrenzt). */
const MAX_JSON_BYTES = 2 * 1024 * 1024;
/** Obergrenze für Anfragen der Monitoring-Agenten (500 Ergebnisse à höchstens ~1 KB passen gut hinein). */
export const MAX_AGENT_JSON_BYTES = 512 * 1024;

/**
 * Client-Adresse für das Audit-Log. Maßgeblich ist der letzte Eintrag von X-Forwarded-For –
 * den hängt der eigene Reverse Proxy an; weiter links stehende Einträge kann der Client frei wählen.
 */
export function clientIp(req: NextRequest): string | undefined {
  const forwarded = req.headers.get("x-forwarded-for")?.split(",").map((part) => part.trim()).filter(Boolean);
  const ip = forwarded?.at(-1) ?? req.headers.get("x-real-ip") ?? undefined;
  return ip?.slice(0, 64);
}

export function requestIdOf(req: NextRequest): string {
  const given = req.headers.get("x-request-id");
  return given && /^[A-Za-z0-9._-]{8,64}$/.test(given) ? given : randomUUID();
}

/**
 * Schutz vor Cross-Site-Anfragen: schreibende Anfragen müssen vom eigenen Ursprung stammen.
 * In Produktion zählt ausschließlich APP_URL; in Entwicklung und Tests zusätzlich der Host der Anfrage
 * (z. B. localhost und 127.0.0.1 nebeneinander).
 */
/**
 * Arbeitsbereich und Kundenportal sind nach Host getrennt (src/lib/portal-host.ts): Auf dem Host des Portals antwortet
 * keine Route des Arbeitsbereichs, auf jedem anderen Host keine des Portals (außer ohne PORTAL_HOSTNAME). Wie „nicht
 * vorhanden“ – nichts verrät, dass es die Route unter einem anderen Namen gibt.
 */
export function assertHostAllowed(req: NextRequest): void {
  if (!apiAllowed({ host: req.headers.get("host"), pathname: req.nextUrl.pathname, portalHostname: env().portal.hostname })) throw new NotFoundError("Seite");
}

function assertSameOrigin(req: NextRequest): void {
  if (req.method === "GET" || req.method === "HEAD") return;
  const origin = req.headers.get("origin");
  if (!origin) return; // Nicht-Browser-Clients senden keinen Origin; Cookies sind zusätzlich SameSite=Lax.
  const e = env();
  const allowed = new Set([new URL(e.APP_URL).origin]);
  if (e.APP_ENV !== "production") {
    const host = req.headers.get("host");
    if (host) {
      allowed.add(`http://${host}`);
      allowed.add(`https://${host}`);
    }
  }
  if (!allowed.has(origin)) throw new ForbiddenError("Anfrage von fremdem Ursprung abgelehnt.");
}

/** Liest den Anfragetext mit harter Größenbegrenzung – unabhängig davon, ob Content-Length gesendet wurde. */
export async function readBodyLimited(req: NextRequest, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  const limit = maxBytes >= 1024 * 1024 ? `${Math.floor(maxBytes / 1024 / 1024)} MB` : `${Math.floor(maxBytes / 1024)} KB`;
  const tooLarge = () => new AppError("too_large", `Die Anfrage ist größer als ${limit}.`, 413);
  if (Number(req.headers.get("content-length") ?? 0) > maxBytes) throw tooLarge();
  if (!req.body) return new Uint8Array(new ArrayBuffer(0));
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
  const body = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/** Liest multipart/form-data mit Größenbegrenzung. */
export async function readFormDataLimited(req: NextRequest, maxBytes: number): Promise<FormData> {
  const body = await readBodyLimited(req, maxBytes);
  try {
    return await new Response(body, { headers: { "content-type": req.headers.get("content-type") ?? "" } }).formData();
  } catch {
    throw new ValidationError("Der Upload konnte nicht gelesen werden.");
  }
}

export function errorResponse(err: unknown, requestId: string): Response {
  const headers = { "x-request-id": requestId, "cache-control": "no-store" };
  if (err instanceof AppError) {
    return Response.json({ error: { code: err.code, message: err.message, details: err.details } }, { status: err.status, headers });
  }
  if (err instanceof ZodError) {
    const details = err.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
    return Response.json({ error: { code: "validation", message: "Die Eingabe ist ungültig.", details } }, { status: 400, headers });
  }
  // Prisma-Fehler ohne Abhängigkeit auf Klassen-Identität auswerten.
  const code = (err as { code?: string } | null)?.code;
  if (code === "P2002") {
    return Response.json({ error: { code: "conflict", message: "Ein Eintrag mit diesen Daten existiert bereits." } }, { status: 409, headers });
  }
  if (code === "P2025") {
    return Response.json({ error: { code: "not_found", message: "Eintrag wurde nicht gefunden." } }, { status: 404, headers });
  }
  if (code === "P2003" || code === "P2014") {
    return Response.json({ error: { code: "conflict", message: "Der Eintrag wird noch verwendet oder verweist auf nicht vorhandene Daten." } }, { status: 409, headers });
  }
  logger.error({ err, requestId }, "Unbehandelter Fehler in API-Route");
  return Response.json({ error: { code: "internal", message: "Interner Fehler. Bitte erneut versuchen.", requestId } }, { status: 500, headers });
}

export function toResponse(result: unknown, requestId: string): Response {
  if (result instanceof Response) {
    result.headers.set("x-request-id", requestId);
    return result;
  }
  if (result === undefined || result === null) return new Response(null, { status: 204, headers: { "x-request-id": requestId } });
  return Response.json(result, { headers: { "x-request-id": requestId, "cache-control": "no-store" } });
}

/**
 * Wrapper für authentifizierte API-Routen: Sitzung, Berechtigung, Ursprungsprüfung,
 * einheitliche Fehlerantworten und Request-Logging.
 */
/**
 * Dauer der Verarbeitung auf dem Server als `Server-Timing` – sichtbar in den Entwicklerwerkzeugen des Browsers
 * (Netzwerk → Zeiten). Enthält nur die Dauer, keine Inhalte.
 */
export function withServerTiming(res: Response, started: number): Response {
  try {
    res.headers.set("Server-Timing", `app;dur=${(performance.now() - started).toFixed(1)}`);
  } catch {
    /* Antwort mit unveränderlichen Kopfzeilen (z. B. Weiterleitung): ohne Zeitangabe. */
  }
  return res;
}

export function api<P extends RouteParams = RouteParams>(options: { permission?: Permission }, handler: AuthedHandler<P>) {
  return async (req: NextRequest, route: { params: Promise<P> }): Promise<Response> => {
    const requestId = requestIdOf(req);
    const started = performance.now();
    let status = 500;
    let userId: string | undefined;
    try {
      assertHostAllowed(req);
      assertSameOrigin(req);
      const session = await resolveSession(req.cookies.get(SESSION_COOKIE)?.value);
      if (!session) throw new UnauthorizedError();
      userId = session.user.id;
      const ctx = ctxFromSession(session, { requestId, ip: clientIp(req) });
      if (options.permission) assertCan(ctx, options.permission);
      const res = toResponse(await handler({ req, ctx, params: await route.params }), requestId);
      status = res.status;
      return withServerTiming(res, started);
    } catch (err) {
      const res = errorResponse(err, requestId);
      status = res.status;
      return withServerTiming(res, started);
    } finally {
      logger.debug({ requestId, method: req.method, path: req.nextUrl.pathname, status, userId, ms: Math.round(performance.now() - started) }, "api");
    }
  };
}

/** Wrapper für Routen ohne Sitzung (Anmeldung, Health). */
export function publicApi<P extends RouteParams = RouteParams>(handler: PublicHandler<P>) {
  return async (req: NextRequest, route: { params: Promise<P> }): Promise<Response> => {
    const requestId = requestIdOf(req);
    try {
      assertHostAllowed(req);
      assertSameOrigin(req);
      return toResponse(await handler({ req, params: await route.params, requestId, ip: clientIp(req) }), requestId);
    } catch (err) {
      return errorResponse(err, requestId);
    }
  };
}

/**
 * Wrapper für die Maschinen-Schnittstelle der Monitoring-Agenten (`/api/agent/v1`): Anmeldung ausschließlich per
 * `Authorization: Bearer <Agent-Schlüssel>` (Hash-Vergleich in konstanter Zeit), keine Sitzung und keine
 * Ursprungsprüfung (es gibt keinen Browser und kein Cookie), Ratenbegrenzung je Agent, einheitliche Fehlerantworten.
 * Gesperrte oder entfernte Agenten erhalten 401. Die Größenbegrenzung setzt `parseAgentBody` durch.
 */
export function agentApi<P extends RouteParams = RouteParams>(handler: AgentHandler<P>) {
  return async (req: NextRequest, route: { params: Promise<P> }): Promise<Response> => {
    const requestId = requestIdOf(req);
    const started = performance.now();
    let status = 500;
    let agentId: string | undefined;
    try {
      const agent = await authenticateAgent(req.headers.get("authorization"));
      agentId = agent.id;
      await consumeAgentRate(agent.id);
      const res = toResponse(await handler({ req, params: await route.params, requestId, ip: clientIp(req), agent }), requestId);
      status = res.status;
      return res;
    } catch (err) {
      const res = errorResponse(err, requestId);
      if (res.status === 401) res.headers.set("www-authenticate", 'Bearer realm="xperteer-agent"');
      status = res.status;
      return res;
    } finally {
      logger.debug({ requestId, method: req.method, path: req.nextUrl.pathname, status, agentId, ms: Math.round(performance.now() - started) }, "agent-api");
    }
  };
}

/** Anfragetext eines Agenten: höchstens MAX_AGENT_JSON_BYTES, gültiges JSON, geprüft mit Zod. */
export async function parseAgentBody<S extends z.ZodType>(req: NextRequest, schema: S): Promise<z.infer<S>> {
  return parseBody(req, schema, MAX_AGENT_JSON_BYTES);
}

export async function parseBody<S extends z.ZodType>(req: NextRequest, schema: S, maxBytes = MAX_JSON_BYTES): Promise<z.infer<S>> {
  const body = await readBodyLimited(req, maxBytes);
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    throw new ValidationError("Der Anfragetext ist kein gültiges JSON.");
  }
  return schema.parse(json);
}

/**
 * Liest Query-Parameter. Der Parameter `filter` darf JSON enthalten; mehrfach vorkommende
 * Parameter werden zu Arrays.
 */
export function parseQuery<S extends z.ZodType>(req: NextRequest, schema: S): z.infer<S> {
  const raw: Record<string, unknown> = {};
  for (const key of new Set(req.nextUrl.searchParams.keys())) {
    const values = req.nextUrl.searchParams.getAll(key);
    raw[key] = values.length > 1 ? values : values[0];
  }
  if (typeof raw.filter === "string") {
    try {
      raw.filter = JSON.parse(raw.filter);
    } catch {
      throw new ValidationError("Der Parameter „filter“ ist kein gültiges JSON.");
    }
  }
  return schema.parse(raw);
}
