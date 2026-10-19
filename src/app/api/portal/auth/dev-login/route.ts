import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { parseBody } from "@/lib/api";
import { contactCtx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { NotFoundError } from "@/lib/errors";
import { audit } from "@/modules/audit/audit";
import { publicPortalApi } from "@/modules/portal/api";
import { PortalLoginDenied } from "@/modules/portal/entra";
import { auditPortalLoginDenied, resolvePortalContact } from "@/modules/portal/login";
import { assertLoginRate } from "@/modules/portal/rate-limits";
import { portalDevLoginSchema } from "@/modules/portal/schemas";
import { createPortalSession, portalCookieName, portalCookieOptions } from "@/modules/portal/session";

/** Mandant des Entwicklungsadapters (kein echter Mandant). */
const DEV_TENANT_ID = "00000000-0000-4000-8000-00000000de00";

/** Objekt-ID, die der Adapter einer Adresse zuordnet, wenn der Test keine vorgibt (stabil je Adresse). */
function devObjectId(email: string): string {
  const h = createHash("sha256").update(`portal-dev:${email}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * ENTWICKLUNGSADAPTER – Anmeldung im Kundenportal ohne Microsoft, als hätte Entra ID das angegebene Konto bestätigt.
 * Durchläuft dieselbe Zuordnung wie die echte Anmeldung (Portalzugang, Bindung an das Konto, Ablehnungen).
 * Nur aktiv bei AUTH_DEV_LOGIN=true (siehe src/lib/env.ts); sonst antwortet die Route mit 404.
 */
export const POST = publicPortalApi(async ({ req, ip, requestId }) => {
  if (!env().devLoginEnabled) throw new NotFoundError("Seite");
  assertLoginRate(ip);
  const input = await parseBody(req, portalDevLoginSchema);
  const profile = { email: input.email, name: input.email, tenantId: input.tenantId ?? DEV_TENANT_ID, objectId: input.objectId ?? devObjectId(input.email) };
  try {
    const contact = await resolvePortalContact(profile);
    const { token, cookieExpiresAt } = await createPortalSession({ contactId: contact.id, authMethod: "DEV", ip, userAgent: req.headers.get("user-agent") });
    await audit(prisma, contactCtx(contact, { ip, requestId }), { action: "portal.login", entityType: "contact", entityId: contact.id, organizationId: contact.organizationId, metadata: { method: "DEV" } });
    const res = NextResponse.json({ ok: true });
    res.cookies.set(portalCookieName(), token, portalCookieOptions(cookieExpiresAt));
    return res;
  } catch (err) {
    if (err instanceof PortalLoginDenied) await auditPortalLoginDenied(err, { ip, requestId });
    throw err;
  }
});
