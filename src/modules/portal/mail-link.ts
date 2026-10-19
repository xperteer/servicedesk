import type { Db } from "@/lib/db";
import { env } from "@/lib/env";
import { escapeHtml } from "@/lib/html";

/**
 * Hinweis auf das Portal am Ende einer ausgehenden Antwort (modules/mail/compose.ts): nur mit eigenem Host des Portals
 * und nur, wenn ein Empfänger im Feld „An“ Ansprechpartner dieses Kunden mit Portalzugang ist und das Ticket dort sieht.
 */
export async function portalLinkHtml(db: Db, ticket: { id: string; number: number; organizationId: string; contactId: string | null }, to: readonly string[]): Promise<string> {
  const portal = env().portal;
  if (!portal.hostname || to.length === 0) return "";
  const contacts = await db.contact.findMany({
    where: { organizationId: ticket.organizationId, portalAccess: true, isActive: true, email: { in: [...to], mode: "insensitive" }, organization: { isActive: true } },
    select: { id: true, portalSeesAllCompanyTickets: true },
  });
  if (!contacts.some((c) => c.portalSeesAllCompanyTickets || c.id === ticket.contactId)) return "";
  const url = `${portal.origin}/tickets/${ticket.number}`;
  return `<p>Sie können dieses Ticket auch im xperteer Kundenportal ansehen und beantworten: <a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p>`;
}
