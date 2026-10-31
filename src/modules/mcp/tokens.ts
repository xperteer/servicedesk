import { randomBytes } from "node:crypto";
import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { AppError, NotFoundError, UnauthorizedError } from "@/lib/errors";
import { audit } from "@/modules/audit/audit";
import { assertCan, requireUser } from "@/modules/auth/permissions";
import { ctxForUser } from "@/modules/auth/session";
import { agentTokenMatches, bearerToken, sha256Hex } from "@/modules/monitoring/tokens";
import type { ApiTokenScope } from "@/generated/prisma/enums";
import type { CreateApiTokenInput } from "./schemas";

/**
 * Tokens für den MCP-Zugang (docs/MCP.md). Ein Token handelt im Namen des Benutzers, der es angelegt hat – mit dessen
 * Rolle und Kundenumfang, abzüglich aller Kunden mit „KI-Verarbeitung ausgeschaltet“ (ein externer Assistent ist ein
 * KI-Anbieter). Gespeichert wird nur der SHA-256-Hash; das Token selbst wird genau einmal angezeigt.
 *
 * Format: `sdm1.<Token-ID>.<32 zufällige Byte, base64url>` – die ID erlaubt das Nachschlagen über den Primärschlüssel,
 * verglichen wird danach der Hash in konstanter Zeit.
 */

const TOKEN_PATTERN = /^sdm1\.([a-z0-9]{20,40})\.([A-Za-z0-9_-]{43})$/;
/** Höchstens so viele Anfragen je Token und Minute. */
export const MCP_RATE_LIMIT_PER_MINUTE = 120;
/** Höchstens so viele aktive Tokens insgesamt (Schutz vor Wildwuchs). */
const MAX_ACTIVE_TOKENS = 50;

export type McpPrincipal = { tokenId: string; name: string; scope: ApiTokenScope; ctx: Ctx };

export const SCOPE_LABEL: Record<ApiTokenScope, string> = {
  READ: "nur lesen",
  READ_NOTES: "lesen, interne Notizen und Tickets anlegen",
};

export function mcpEndpoint(): string {
  return `${env().APP_URL.replace(/\/+$/, "")}/api/mcp`;
}

const view = (t: { id: string; name: string; last4: string; scope: ApiTokenScope; expiresAt: Date | null; revokedAt: Date | null; lastUsedAt: Date | null; createdAt: Date; user: { id: string; name: string } }, now: Date) => ({
  id: t.id,
  name: t.name,
  last4: t.last4,
  scope: t.scope,
  user: t.user,
  expiresAt: t.expiresAt,
  revokedAt: t.revokedAt,
  lastUsedAt: t.lastUsedAt,
  createdAt: t.createdAt,
  /** aktiv | abgelaufen | widerrufen */
  state: t.revokedAt ? ("revoked" as const) : t.expiresAt && t.expiresAt <= now ? ("expired" as const) : ("active" as const),
});
export type ApiTokenView = ReturnType<typeof view>;

const select = { id: true, name: true, last4: true, scope: true, expiresAt: true, revokedAt: true, lastUsedAt: true, createdAt: true, user: { select: { id: true, name: true } } } as const;

export async function listApiTokens(ctx: Ctx) {
  assertCan(ctx, "apitoken.manage");
  const now = new Date();
  const rows = await prisma.apiToken.findMany({ orderBy: [{ revokedAt: { sort: "asc", nulls: "first" } }, { createdAt: "desc" }], take: 200, select });
  return { endpoint: mcpEndpoint(), tokens: rows.map((r) => view(r, now)) };
}

/** Legt ein Token an; es handelt im Namen des anlegenden Administrators. Das Token steht nur in dieser Antwort. */
export async function createApiToken(ctx: Ctx, input: CreateApiTokenInput, now = new Date()) {
  assertCan(ctx, "apitoken.manage");
  const user = requireUser(ctx);
  const active = await prisma.apiToken.count({ where: { revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] } });
  if (active >= MAX_ACTIVE_TOKENS) throw new AppError("conflict", `Es gibt bereits ${MAX_ACTIVE_TOKENS} aktive Tokens. Bitte nicht mehr benötigte widerrufen.`, 409);
  const expiresAt = input.validDays ? new Date(now.getTime() + input.validDays * 86_400_000) : null;
  const secret = randomBytes(32).toString("base64url");
  return prisma.$transaction(async (tx) => {
    // Zuerst anlegen (ID für das Token), dann den Hash des vollständigen Tokens eintragen.
    const created = await tx.apiToken.create({ data: { name: input.name, tokenHash: "-", last4: secret.slice(-4), userId: user.id, scope: input.scope, expiresAt }, select: { id: true } });
    const token = `sdm1.${created.id}.${secret}`;
    const row = await tx.apiToken.update({ where: { id: created.id }, data: { tokenHash: sha256Hex(token) }, select });
    await audit(tx, ctx, { action: "apitoken.create", entityType: "api_token", entityId: row.id, metadata: { name: row.name, scope: row.scope, expiresAt: expiresAt?.toISOString() ?? null } });
    return { token, endpoint: mcpEndpoint(), apiToken: view(row, now) };
  });
}

export async function revokeApiToken(ctx: Ctx, id: string, now = new Date()) {
  assertCan(ctx, "apitoken.manage");
  const before = await prisma.apiToken.findUnique({ where: { id }, select });
  if (!before) throw new NotFoundError("Token");
  if (before.revokedAt) return view(before, now);
  return prisma.$transaction(async (tx) => {
    const row = await tx.apiToken.update({ where: { id }, data: { revokedAt: now }, select });
    await audit(tx, ctx, { action: "apitoken.revoke", entityType: "api_token", entityId: id, metadata: { name: row.name } });
    return view(row, now);
  });
}

const invalidToken = () => new UnauthorizedError("Token ungültig, abgelaufen oder widerrufen.");

/**
 * Prüft `Authorization: Bearer …` und baut den Kontext: Rolle und Kundenumfang des Benutzers zum jetzigen Zeitpunkt
 * (deaktiviert → 401), eingeschränkt auf Kunden mit erlaubter KI-Verarbeitung. Immer dieselbe 401 bei jedem Fehler.
 */
export async function authenticateMcp(authorization: string | null, meta: { requestId?: string; ip?: string } = {}, now = new Date()): Promise<McpPrincipal> {
  const token = bearerToken(authorization);
  const match = token ? TOKEN_PATTERN.exec(token) : null;
  if (!token || !match) throw invalidToken();
  const row = await prisma.apiToken.findUnique({ where: { id: match[1]! }, select: { id: true, name: true, tokenHash: true, scope: true, userId: true, revokedAt: true, expiresAt: true } });
  // Auch ohne Eintrag wird ein Hash verglichen, damit die Antwortzeit nicht verrät, ob es die ID gibt.
  const matches = agentTokenMatches(token, row?.tokenHash ?? "0".repeat(64));
  if (!row || !matches || row.revokedAt || (row.expiresAt && row.expiresAt <= now)) throw invalidToken();
  const userCtx = await ctxForUser(row.userId);
  if (!userCtx) throw invalidToken();

  const allowed = await prisma.organization.findMany({
    where: { aiProcessing: "ALLOWED", ...(userCtx.scope.kind === "restricted" ? { id: { in: userCtx.scope.organizationIds } } : {}) },
    select: { id: true },
  });
  const ctx: Ctx = { ...userCtx, scope: { kind: "restricted", organizationIds: allowed.map((o) => o.id) }, apiToken: { id: row.id, name: row.name }, ...meta };
  return { tokenId: row.id, name: row.name, scope: row.scope, ctx };
}

/** Ratenbegrenzung je Token (Minutenfenster in der Datenbank) und Zeitpunkt der letzten Nutzung. */
export async function consumeMcpRate(tokenId: string, ip: string | undefined, now = new Date()): Promise<void> {
  const windowStart = new Date(now.getTime() - 60_000);
  const rows = await prisma.$queryRaw<{ rateCount: number }[]>`
    UPDATE "ApiToken"
       SET "rateCount" = CASE WHEN "rateWindowStart" IS NULL OR "rateWindowStart" <= ${windowStart} THEN 1 ELSE "rateCount" + 1 END,
           "rateWindowStart" = CASE WHEN "rateWindowStart" IS NULL OR "rateWindowStart" <= ${windowStart} THEN ${now} ELSE "rateWindowStart" END,
           "lastUsedAt" = ${now},
           "lastUsedIp" = ${ip?.slice(0, 64) ?? null}
     WHERE "id" = ${tokenId}
     RETURNING "rateCount"`;
  if ((rows[0]?.rateCount ?? 0) > MCP_RATE_LIMIT_PER_MINUTE) {
    throw new AppError("rate_limited", `Zu viele Anfragen mit diesem Token (höchstens ${MCP_RATE_LIMIT_PER_MINUTE} je Minute).`, 429);
  }
}
