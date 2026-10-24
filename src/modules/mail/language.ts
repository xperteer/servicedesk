import type { Db } from "@/lib/db";
import { effectiveLanguage, type Lang } from "@/lib/language";

/**
 * Sprache ausgehender E-Mails (docs/MAIL.md, Abschnitt „Sprachen“) – bestimmt aus den Stammdaten, nie aus dem Text:
 *
 *  - Antwort: der erste Empfänger unter „An“, der Ansprechpartner dieses Kunden ist; sonst der Ansprechpartner des
 *    Tickets; sonst die Standardsprache des Kunden.
 *  - Eingangsbestätigung, Umfrage, Erinnerung einer Regel: der Ansprechpartner (eigene Sprache, sonst Standard des Kunden).
 *  - Weiterleitung an Dritte: die Sprache des Kunden des Tickets (Ansprechpartner, sonst Standard des Kunden).
 */

/** Sprache eines Ansprechpartners (eigene → Standard seines Kunden → Deutsch). */
export async function contactLanguage(db: Db, contactId: string | null | undefined, organizationId: string): Promise<Lang> {
  const [contact, org] = await Promise.all([
    contactId ? db.contact.findFirst({ where: { id: contactId, organizationId }, select: { language: true } }) : null,
    db.organization.findUnique({ where: { id: organizationId }, select: { defaultLanguage: true } }),
  ]);
  return effectiveLanguage(contact?.language, org?.defaultLanguage);
}

/** Sprache einer Antwort an `to` – siehe oben. */
export async function languageForRecipients(db: Db, ticket: { organizationId: string; contactId?: string | null }, to: readonly string[]): Promise<Lang> {
  const org = await db.organization.findUnique({ where: { id: ticket.organizationId }, select: { defaultLanguage: true } });
  if (to.length > 0) {
    const contacts = await db.contact.findMany({ where: { organizationId: ticket.organizationId, email: { in: [...to], mode: "insensitive" } }, select: { email: true, language: true } });
    for (const address of to) {
      const match = contacts.find((c) => c.email?.toLowerCase() === address.toLowerCase());
      if (match) return effectiveLanguage(match.language, org?.defaultLanguage);
    }
  }
  if (ticket.contactId) {
    const contact = await db.contact.findFirst({ where: { id: ticket.contactId, organizationId: ticket.organizationId }, select: { language: true } });
    if (contact) return effectiveLanguage(contact.language, org?.defaultLanguage);
  }
  return effectiveLanguage(null, org?.defaultLanguage);
}
