import { NextResponse } from "next/server";
import { publicApi } from "@/lib/api";
import { prisma } from "@/lib/db";
import { audit } from "@/modules/audit/audit";
import { ctxFromSession, destroySession, resolveSession, SESSION_COOKIE } from "@/modules/auth/session";

export const POST = publicApi(async ({ req, ip, requestId }) => {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (token) {
    const session = await resolveSession(token);
    if (session) await audit(prisma, ctxFromSession(session, { ip, requestId }), { action: "auth.logout", entityType: "user", entityId: session.user.id });
    await destroySession(token);
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(SESSION_COOKIE);
  return res;
});
