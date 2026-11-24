import { MAIL_LOGO_CID, mailDocument, mailFrame } from "@/lib/mail-brand";
import { signatureLogo } from "./signature-style";

/** Eingebettetes Bild einer direkt gesendeten E-Mail. */
export type InlineImage = { name: string; contentType: string; data: Buffer; contentId: string };

/**
 * E-Mails außerhalb eines Tickets (Anmeldung und Einladung ins Kundenportal, Einladung und Benachrichtigungen für
 * Mitarbeiter) im gemeinsamen Rahmen: feste Breite, Kopf mit Logo, Fuß mit den Pflichtangaben (lib/mail-brand.ts).
 * `footerNote`: Hinweis über den Pflichtangaben, z. B. dass die E-Mail automatisch gesendet wurde.
 */
export async function framedSystemMail(innerHtml: string, footerNote?: string): Promise<{ bodyHtml: string; inlineImages: InlineImage[] }> {
  const logo = await signatureLogo();
  return {
    bodyHtml: mailDocument(mailFrame(innerHtml, { logoAvailable: logo !== null, footerNote })),
    inlineImages: logo ? [{ name: "xperteer.png", contentType: "image/png", data: logo, contentId: MAIL_LOGO_CID }] : [],
  };
}
