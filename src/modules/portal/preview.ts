import type { Ctx, PortalContact } from "@/lib/context";
import { contactCtx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { NotFoundError } from "@/lib/errors";
import { effectiveLanguage, type Lang } from "@/lib/language";
import { audit } from "@/modules/audit/audit";
import { assertCan, assertOrgAccess } from "@/modules/auth/permissions";
import { contactDisplayName } from "./session";

/**
 * Vorschau des Kundenportals für Mitarbeiter: Die Daten entstehen mit denselben Funktionen wie im Portal, aus Sicht
 * eines Ansprechpartners (nur seine bzw. alle Tickets seiner Firma, nur öffentliche Nachrichten, freigegebene Artikel).
 * Ausschließlich lesend – es gibt keine Portal-Sitzung, keine Anmeldung als Kunde und keine Schreibfunktion. Der
 * Mitarbeiter braucht Zugriff auf den Kunden; der Aufruf der Vorschau wird protokolliert.
 */

export type PortalPreview = {
  ctx: Ctx & { contact: PortalContact };
  contact: PortalContact;
  organizationName: string;
  language: Lang;
  /** Hat der Ansprechpartner tatsächlich Zugang zum Portal? (Die Vorschau geht auch ohne.) */
  portalAccess: boolean;
};

export async function portalPreview(ctx: Ctx, contactId: string): Promise<PortalPreview> {
  assertCan(ctx, "customer.read");
  assertCan(ctx, "ticket.read");
  const c = await prisma.contact.findUnique({
    where: { id: contactId },
    select: {
      id: true,
      organizationId: true,
      firstName: true,
      lastName: true,
      email: true,
      language: true,
      portalAccess: true,
      portalSeesAllCompanyTickets: true,
      isActive: true,
      organization: { select: { name: true, defaultLanguage: true } },
    },
  });
  if (!c) throw new NotFoundError("Ansprechpartner");
  assertOrgAccess(ctx, c.organizationId, "Ansprechpartner");
  const contact: PortalContact = { id: c.id, organizationId: c.organizationId, name: contactDisplayName(c), email: c.email ?? "", seesAllCompanyTickets: c.portalSeesAllCompanyTickets };
  return {
    ctx: contactCtx(contact, { requestId: ctx.requestId }),
    contact,
    organizationName: c.organization.name,
    language: effectiveLanguage(c.language, c.organization.defaultLanguage),
    portalAccess: c.portalAccess && c.isActive,
  };
}

/** Protokolliert das Öffnen der Vorschau (einmal je Aufruf der Seite, nicht je Datenabruf). */
export async function auditPortalPreview(ctx: Ctx, preview: PortalPreview): Promise<void> {
  await audit(prisma, ctx, {
    action: "portal.preview",
    entityType: "contact",
    entityId: preview.contact.id,
    organizationId: preview.contact.organizationId,
    metadata: { contact: preview.contact.name },
  });
}

/**
 * Antwort der Vorschau-API: Verweise auf Anhänge und Profilbilder zeigen auf die Schnittstellen der Mitarbeiter (die
 * des Portals sind unter dem Host des Arbeitsbereichs nicht erreichbar).
 */
export function previewResponse(data: unknown): Response {
  const text = JSON.stringify(data).replaceAll("/api/portal/attachments/", "/api/v1/attachments/").replaceAll("/api/portal/agents/", "/api/v1/users/");
  return new Response(text, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store" } });
}
