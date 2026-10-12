import { NextResponse } from "next/server";
import { z } from "zod";
import { parseBody, publicApi } from "@/lib/api";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { NotFoundError } from "@/lib/errors";
import { audit } from "@/modules/audit/audit";
import { createSession, SESSION_COOKIE, sessionCookieOptions } from "@/modules/auth/session";

/**
 * ENTWICKLUNGSADAPTER – Anmeldung ohne Entra ID als vorhandener Benutzer.
 * Nur aktiv bei AUTH_DEV_LOGIN=true und APP_ENV ≠ production; sonst antwortet die Route mit 404.
 */
function assertEnabled(): void {
  if (!env().devLoginEnabled) throw new NotFoundError("Seite");
}

export const GET = publicApi(async () => {
  assertEnabled();
  const users = await prisma.user.findMany({ where: { isActive: true }, orderBy: [{ role: "asc" }, { name: "asc" }], select: { id: true, name: true, email: true, role: true } });
  return { users };
});

export const POST = publicApi(async ({ req, ip, requestId }) => {
  assertEnabled();
  const { userId } = await parseBody(req, z.object({ userId: z.string().min(1) }));
  const user = await prisma.user.findFirst({ where: { id: userId, isActive: true } });
  if (!user) throw new NotFoundError("Benutzer");
  const { token, cookieExpiresAt } = await createSession({ userId: user.id, authMethod: "DEV", ip, userAgent: req.headers.get("user-agent") });
  await audit(
    prisma,
    { actorType: "USER", user: { id: user.id, email: user.email, name: user.name, role: user.role }, scope: { kind: "all" }, ip, requestId },
    { action: "auth.login", entityType: "user", entityId: user.id, metadata: { method: "DEV" } },
  );
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions(cookieExpiresAt));
  return res;
});
