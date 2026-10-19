import { contactCtx, type PortalContact } from "@/lib/context";
import { prisma } from "@/lib/db";
import { logger } from "@/lib/logger";
import { audit } from "@/modules/audit/audit";
import { PortalLoginDenied, type PortalProfile } from "./entra";
import { contactDisplayName } from "./session";

/**
 * Ordnet ein Microsoft-Konto einem Ansprechpartner zu. Zugang hat nur, wessen E-Mail-Adresse (ohne Beachtung der
 * Groß-/Kleinschreibung) zu genau einem Ansprechpartner mit „Zugang zum Kundenportal“ gehört – aktiv, bei einem aktiven
 * Kunden. Es gibt keine Selbstregistrierung.
 *
 * Bindung an das Konto: Bei der ersten Anmeldung werden Mandant (tid) und Objekt-ID (oid) gespeichert. Spätere
 * Anmeldungen müssen von genau diesem Konto kommen. Wird die Adresse im Unternehmen des Kunden später einem anderen
 * Konto gegeben (oder in einem anderen Mandanten angelegt), genügt sie allein nicht mehr. Ändert ein Mitarbeiter die
 * E-Mail-Adresse des Ansprechpartners oder entzieht den Zugang, wird die Bindung aufgehoben (organizations/service.ts).
 */
const NO_ACCESS = "Kein Zugang – bitte wenden Sie sich an xperteer.";

export async function resolvePortalContact(profile: PortalProfile): Promise<PortalContact & { organizationName: string }> {
  const subject = { email: profile.email, tenantId: profile.tenantId };
  const include = { organization: { select: { name: true, isActive: true } } } as const;

  let contact = await prisma.contact.findFirst({ where: { portalEntraTenantId: profile.tenantId, portalEntraObjectId: profile.objectId }, include });
  if (contact) {
    // Das gebundene Konto muss weiterhin die hinterlegte Adresse tragen.
    if (contact.email?.toLowerCase() !== profile.email) throw new PortalLoginDenied("no_contact", NO_ACCESS, { ...subject, contactId: contact.id });
  } else {
    const matches = await prisma.contact.findMany({ where: { email: { equals: profile.email, mode: "insensitive" } }, include });
    const eligible = matches.filter((c) => c.portalAccess && c.isActive && c.organization.isActive);
    if (eligible.length === 0) {
      const reason = matches.length === 0 ? "no_contact" : matches.some((c) => c.portalAccess) ? "inactive" : "not_enabled";
      throw new PortalLoginDenied(reason, NO_ACCESS, { ...subject, contactId: matches[0]?.id });
    }
    if (eligible.length > 1) {
      // Dieselbe Adresse bei mehreren Kunden mit Portalzugang: Die Anmeldung allein entscheidet nicht, welche Firma gemeint ist.
      logger.warn({ email: profile.email, contacts: eligible.map((c) => c.id) }, "Portal-Anmeldung abgelehnt: Adresse bei mehreren Kunden freigeschaltet");
      throw new PortalLoginDenied("ambiguous", NO_ACCESS, subject);
    }
    contact = eligible[0]!;
    if (contact.portalEntraObjectId) throw new PortalLoginDenied("linked_elsewhere", NO_ACCESS, { ...subject, contactId: contact.id });
    // Erste Anmeldung: Konto binden – nur, wenn inzwischen niemand anderes gebunden hat (gleichzeitige Anmeldungen).
    let bound = 0;
    try {
      bound = (
        await prisma.contact.updateMany({
          where: { id: contact.id, portalEntraObjectId: null },
          data: { portalEntraTenantId: profile.tenantId, portalEntraObjectId: profile.objectId, portalLinkedAt: new Date() },
        })
      ).count;
    } catch (err) {
      // Eindeutigkeit (tid, oid): Dieses Konto ist schon einem anderen Ansprechpartner zugeordnet.
      if ((err as { code?: string } | null)?.code === "P2002") throw new PortalLoginDenied("linked_elsewhere", NO_ACCESS, { ...subject, contactId: contact.id });
      throw err;
    }
    if (bound !== 1) throw new PortalLoginDenied("linked_elsewhere", NO_ACCESS, { ...subject, contactId: contact.id });
    const view = toPortalContact(contact);
    await audit(prisma, contactCtx(view), {
      action: "contact.portal_link",
      entityType: "contact",
      entityId: contact.id,
      organizationId: contact.organizationId,
      metadata: { tenantId: profile.tenantId, objectId: profile.objectId },
    });
  }

  if (!contact.portalAccess) throw new PortalLoginDenied("not_enabled", NO_ACCESS, { ...subject, contactId: contact.id });
  if (!contact.isActive || !contact.organization.isActive) throw new PortalLoginDenied("inactive", NO_ACCESS, { ...subject, contactId: contact.id });
  return toPortalContact(contact);
}

function toPortalContact(c: { id: string; organizationId: string; firstName: string | null; lastName: string; email: string | null; portalSeesAllCompanyTickets: boolean; organization: { name: string } }) {
  return { id: c.id, organizationId: c.organizationId, organizationName: c.organization.name, name: contactDisplayName(c), email: c.email ?? "", seesAllCompanyTickets: c.portalSeesAllCompanyTickets };
}

/** Protokolliert eine abgelehnte Anmeldung im Portal (Fehler beim Protokollieren ändern nichts an der Ablehnung). */
export async function auditPortalLoginDenied(err: PortalLoginDenied, request: { ip?: string; requestId?: string }): Promise<void> {
  try {
    await audit(
      prisma,
      { actorType: "SYSTEM", user: null, scope: { kind: "all" }, ip: request.ip, requestId: request.requestId },
      {
        action: "portal.login_denied",
        entityType: "contact",
        entityId: err.subject.contactId ?? "unbekannt",
        metadata: { reason: err.reason, email: err.subject.email ?? null, tenantId: err.subject.tenantId ?? null },
      },
    );
  } catch (auditError) {
    logger.error({ err: auditError }, "Abgelehnte Portal-Anmeldung konnte nicht protokolliert werden");
  }
}
