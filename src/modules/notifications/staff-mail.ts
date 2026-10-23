import { env } from "@/lib/env";
import { escapeHtml } from "@/lib/html";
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

export function staffMailContent(mail: StaffMail, appUrl: string = env().APP_URL): { subject: string; bodyHtml: string } {
  const ref = mail.ticket ? `#${mail.ticket.number} ${mail.ticket.subject}` : null;
  const subject = `ServiceDesk: ${mail.title}${ref ? ` – ${ref}` : ""}`.replace(/[\r\n]+/g, " ").slice(0, 250);
  const link = new URL(mail.url, appUrl).toString();
  const bodyHtml = [
    `<p style="font:600 15px/1.4 sans-serif;margin:0 0 6px">${escapeHtml(mail.title)}</p>`,
    ref ? `<p style="font:14px/1.4 sans-serif;margin:0 0 12px">${escapeHtml(ref)}</p>` : "",
    mail.note ? `<p style="font:13px/1.4 sans-serif;margin:0 0 12px;color:#555">${escapeHtml(mail.note)}</p>` : "",
    `<p style="margin:0 0 18px"><a href="${escapeHtml(link)}" style="font:600 14px sans-serif;color:#0b5cad">Im ServiceDesk öffnen</a></p>`,
    `<p style="font:12px/1.4 sans-serif;color:#777;margin:0">Automatische Benachrichtigung – bitte nicht antworten. Einstellen unter „Mein Profil“ → „Benachrichtigungen“.</p>`,
  ].join("");
  return { subject, bodyHtml };
}

/** Sendet eine Benachrichtigung; `marker` kennzeichnet die E-Mail als eigene Nachricht des ServiceDesk. */
export async function sendStaffMail(mail: StaffMail, marker: string): Promise<void> {
  const content = staffMailContent(mail);
  await graphClient().sendMail({ to: mail.to, subject: content.subject, bodyHtml: content.bodyHtml }, marker, [AUTO_RESPONSE_SUPPRESS_HEADER]);
}
