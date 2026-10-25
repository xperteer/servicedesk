import { NextResponse } from "next/server";
import { z } from "zod";
import { parseBody } from "@/lib/api";
import { contactCtx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { audit } from "@/modules/audit/audit";
import { publicPortalApi } from "@/modules/portal/api";
import { redeemEmailLogin } from "@/modules/portal/email-login";
import { safePortalReturnTo } from "@/modules/portal/entra";
import { assertLoginRate } from "@/modules/portal/rate-limits";
import { createPortalSession, portalCookieName, portalCookieOptions } from "@/modules/portal/session";

const schema = z.union([
  z.object({ token: z.string().min(20).max(100), returnTo: z.string().max(500).optional() }),
  z.object({ email: z.email().max(320), code: z.string().trim().regex(/^\d{6}$/, "Bitte den sechsstelligen Code aus der E-Mail eingeben."), returnTo: z.string().max(500).optional() }),
]);

/** Anmeldung mit dem Link (Token) oder mit Adresse und Code aus der E-Mail: legt die Portal-Sitzung an. */
export const POST = publicPortalApi(async ({ req, ip, requestId }) => {
  assertLoginRate(ip);
  const input = await parseBody(req, schema);
  const contact = await redeemEmailLogin("token" in input ? { token: input.token } : { email: input.email, code: input.code });
  const { token, cookieExpiresAt } = await createPortalSession({ contactId: contact.id, authMethod: "EMAIL", ip, userAgent: req.headers.get("user-agent") });
  await audit(prisma, contactCtx(contact, { ip, requestId }), { action: "portal.login", entityType: "contact", entityId: contact.id, organizationId: contact.organizationId, metadata: { method: "EMAIL", via: "token" in input ? "link" : "code" } });
  const res = NextResponse.json({ ok: true, redirect: safePortalReturnTo(input.returnTo, env().portal.pathPrefix) });
  res.cookies.set(portalCookieName(), token, portalCookieOptions(cookieExpiresAt));
  return res;
});
