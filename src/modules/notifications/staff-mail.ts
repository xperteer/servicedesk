import { env } from "@/lib/env";
import { mailButton, mailHeading, mailParagraph } from "@/lib/mail-brand";
import { framedSystemMail } from "@/modules/mail/system-mail";
import { AUTO_RESPONSE_SUPPRESS_HEADER } from "@/modules/mail/graph";
import { graphClient, mailConfig } from "@/modules/mail/mailbox";

/**
 * E-Mail-Benachrichtigungen an Mitarbeiter – bewusst getrennt vom Versand an Kunden (mail/outbound.ts): keine Nachricht
 * im Ticket, kein `MailMessage`, keine Signatur, keine Ticketkennung im Betreff. Gesendet wird mit `sendMail` aus dem
 * Support-Postfach (dieselbe Berechtigung `Application Mail.Send`, beschränkt auf dieses Postfach – der Empfänger ist
 * dabei frei) und ohne Kopie in „Gesendete Elemente“. Ohne eingerichtetes Postfach gibt es diesen Kanal nicht.
 */

export function staffMailAvailable(): boolean {
  return mailConfig() !== null;
}

export type StaffMail = { to: string; title: string; ticket: { number: number; subject: string } | null; url: string; note?: string | null };

/** Hinweis im Fuß jeder Benachrichtigung an Mitarbeiter. */
export const STAFF_MAIL_NOTE = "Automatische Benachrichtigung – bitte nicht antworten. Einstellen unter „Mein Profil“ → „Benachrichtigungen“.";

export function staffMailContent(mail: StaffMail, appUrl: string = env().APP_URL): { subject: string; bodyHtml: string } {
  const ref = mail.ticket ? `#${mail.ticket.number} ${mail.ticket.subject}` : null;
  const subject = `ServiceDesk: ${mail.title}${ref ? ` – ${ref}` : ""}`.replace(/[\r\n]+/g, " ").slice(0, 250);
  const link = new URL(mail.url, appUrl).toString();
  // Bausteine des gemeinsamen Erscheinungsbilds (lib/mail-brand.ts); Rahmen, Logo und Fuß setzt der Versand.
  const bodyHtml = [mailHeading(mail.title), ref ? mailParagraph(ref, "body", 12) : "", mail.note ? mailParagraph(mail.note, "small", 12) : "", mailButton(link, "Im ServiceDesk öffnen")].join("");
  return { subject, bodyHtml };
}

/** Sendet eine Benachrichtigung; `marker` kennzeichnet die E-Mail als eigene Nachricht des ServiceDesk. */
export async function sendStaffMail(mail: StaffMail, marker: string): Promise<void> {
  const content = staffMailContent(mail);
  const framed = await framedSystemMail(content.bodyHtml, STAFF_MAIL_NOTE);
  await graphClient().sendMail({ to: mail.to, subject: content.subject, ...framed }, marker, [AUTO_RESPONSE_SUPPRESS_HEADER]);
}
