import { NextResponse } from "next/server";
import { contactCtx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { audit } from "@/modules/audit/audit";
import { portalToken, publicPortalApi } from "@/modules/portal/api";
import { destroyPortalSession, portalCookieName, portalCookieOptions, resolvePortalSession } from "@/modules/portal/session";

/** Abmelden im Kundenportal. */
export const POST = publicPortalApi(async ({ req, ip, requestId }) => {
  const token = portalToken(req);
  if (token) {
    const session = await resolvePortalSession(token);
    if (session) {
      const { organizationName: _, ...contact } = session.contact;
      await audit(prisma, contactCtx(contact, { ip, requestId }), { action: "portal.logout", entityType: "contact", entityId: contact.id, organizationId: contact.organizationId });
    }
    await destroyPortalSession(token);
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.set(portalCookieName(), "", portalCookieOptions(new Date(0)));
  return res;
});
