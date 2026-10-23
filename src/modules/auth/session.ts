import { createHash, randomBytes } from "node:crypto";
import type { AuthMethod } from "@/generated/prisma/enums";
import type { Ctx, OrgScope, SessionUser } from "@/lib/context";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";

export const SESSION_COOKIE = "sd_session";
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function sessionCookieOptions(expires?: Date) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: env().APP_URL.startsWith("https://"),
    path: "/",
    ...(expires ? { expires } : {}),
  };
}

export async function createSession(input: { userId: string; authMethod: AuthMethod; ip?: string | null; userAgent?: string | null }) {
  const token = randomBytes(32).toString("base64url");
  const now = Date.now();
  const expiresAt = new Date(now + Math.min(env().SESSION_TTL_HOURS, env().SESSION_MAX_HOURS) * 3_600_000);
  // Das Cookie lebt bis zur absoluten Obergrenze; die Leerlauf-Frist setzt der Server durch.
  const cookieExpiresAt = new Date(now + env().SESSION_MAX_HOURS * 3_600_000);
  await prisma.session.create({
    data: {
      tokenHash: hashToken(token),
      userId: input.userId,
      authMethod: input.authMethod,
      ip: input.ip ?? null,
      userAgent: input.userAgent?.slice(0, 300) ?? null,
      expiresAt,
    },
  });
  await prisma.user.update({ where: { id: input.userId }, data: { lastLoginAt: new Date() } });
  return { token, expiresAt, cookieExpiresAt };
}

export async function destroySession(token: string): Promise<void> {
  await prisma.session.deleteMany({ where: { tokenHash: hashToken(token) } });
}

export type ResolvedSession = { user: SessionUser; scope: OrgScope; expiresAt: Date };

/** Löst ein Sitzungstoken auf. Liefert null bei unbekannter, abgelaufener Sitzung oder deaktiviertem Benutzer. */
export async function resolveSession(token: string | undefined | null): Promise<ResolvedSession | null> {
  if (!token) return null;
  const session = await prisma.session.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: { include: { organizationAccess: { select: { organizationId: true } } } } },
  });
  if (!session) return null;
  const now = Date.now();
  // Absolute Obergrenze: auch eine dauerhaft genutzte Sitzung endet (begrenzt den Wert eines gestohlenen Tokens).
  const absoluteEnd = session.createdAt.getTime() + env().SESSION_MAX_HOURS * 3_600_000;
  if (session.expiresAt.getTime() <= now || absoluteEnd <= now || !session.user.isActive) {
    await prisma.session.deleteMany({ where: { id: session.id } });
    return null;
  }
  let expiresAt = session.expiresAt;
  if (now - session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
    // Gleitende Verlängerung bei Aktivität, höchstens alle fünf Minuten geschrieben.
    expiresAt = new Date(Math.min(now + env().SESSION_TTL_HOURS * 3_600_000, absoluteEnd));
    await prisma.session.updateMany({ where: { id: session.id }, data: { lastSeenAt: new Date(now), expiresAt } });
  }
  const u = session.user;
  const scope: OrgScope =
    u.role === "ADMIN" || !u.restrictedToOrganizations
      ? { kind: "all" }
      : { kind: "restricted", organizationIds: u.organizationAccess.map((a) => a.organizationId) };
  return { user: { id: u.id, email: u.email, name: u.name, role: u.role }, scope, expiresAt };
}

export function ctxFromSession(session: ResolvedSession, meta: { requestId?: string; ip?: string } = {}): Ctx {
  return { actorType: "USER", user: session.user, scope: session.scope, ...meta };
}

/**
 * Kontext eines Benutzers ohne Sitzung – für Vorgänge, die der Worker in seinem Namen ausführt (Senden einer geplanten
 * Antwort). Rolle und Kundenumfang gelten wie bei einer Anmeldung zu diesem Zeitpunkt; `null` für deaktivierte Benutzer.
 */
export async function ctxForUser(userId: string): Promise<Ctx | null> {
  const u = await prisma.user.findUnique({ where: { id: userId }, include: { organizationAccess: { select: { organizationId: true } } } });
  if (!u || !u.isActive) return null;
  const scope: OrgScope = u.role === "ADMIN" || !u.restrictedToOrganizations ? { kind: "all" } : { kind: "restricted", organizationIds: u.organizationAccess.map((a) => a.organizationId) };
  return { actorType: "USER", user: { id: u.id, email: u.email, name: u.name, role: u.role }, scope };
}

export async function deleteExpiredSessions(now = new Date()): Promise<number> {
  const result = await prisma.session.deleteMany({ where: { expiresAt: { lt: now } } });
  return result.count;
}
