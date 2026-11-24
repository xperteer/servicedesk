import type { Db } from "@/lib/db";
import { env } from "@/lib/env";
import { escapeHtml, htmlToText, replaceInlineImages, sanitizeRichText } from "@/lib/html";
import type { Lang } from "@/lib/language";

/**
 * Bisheriger Verlauf unter einer Antwort per E-Mail (Verwaltung → E-Mail → „Verlauf in Antworten“) – wie die
 * zitierte Antwort in Outlook: oben die neue Nachricht, darunter die letzten öffentlichen Nachrichten, neueste zuerst.
 *
 *  - Nur öffentliche Nachrichten von Kunde und Mitarbeitern: keine internen Notizen, keine Weiterleitungen an Dritte
 *    und deren Antworten, keine Systemnachrichten (Eingangsbestätigung, Umfrage).
 *  - Höchstens 5 Nachrichten; sehr lange Nachrichten werden gekürzt. Anhänge werden nur genannt, nicht erneut gesendet,
 *    eingebettete Bilder durch ihren Alternativtext ersetzt.
 *  - Der Inhalt jeder Nachricht wird bereinigt; Rahmen und Formatierung des Zitats setzt diese Funktion selbst.
 */

export const HISTORY_MAX_MESSAGES = 5;
const MAX_TEXT_CHARS = 4_000;

const LABEL: Record<Lang, { title: (reference: string) => string; attachments: string; shortened: string; locale: string }> = {
  DE: { title: (n) => `Bisheriger Verlauf zu Ticket ${n}`, attachments: "Anhänge", shortened: "(gekürzt – vollständig im Ticket)", locale: "de-DE" },
  EN: { title: (n) => `Previous messages in ticket ${n}`, attachments: "Attachments", shortened: "(shortened – see the ticket for the full text)", locale: "en-GB" },
};

function formatWhen(date: Date, language: Lang): string {
  return new Intl.DateTimeFormat(LABEL[language].locale, { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" }).format(date).replace(",", "");
}

function bodyOf(html: string, language: Lang): string {
  const clean = sanitizeRichText(replaceInlineImages(html));
  const text = htmlToText(clean);
  if (text.length <= MAX_TEXT_CHARS) return clean;
  // Sehr lang (z. B. weitergeleitete Protokolle): als gekürzter Text.
  const paragraphs = text
    .slice(0, MAX_TEXT_CHARS)
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
  return `${paragraphs}<p><em>… ${escapeHtml(LABEL[language].shortened)}</em></p>`;
}

export async function historyQuoteHtml(db: Db, input: { ticketId: string; ticketNumber: number; excludeCommentId: string; language: Lang }): Promise<string> {
  const comments = await db.comment.findMany({
    where: { ticketId: input.ticketId, id: { not: input.excludeCommentId }, visibility: "PUBLIC", forward: null, authorType: { in: ["CONTACT", "AGENT"] }, survey: { is: null }, ruleName: null },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: HISTORY_MAX_MESSAGES,
    select: {
      bodyHtml: true,
      createdAt: true,
      authorType: true,
      authorUser: { select: { name: true } },
      authorContact: { select: { firstName: true, lastName: true } },
      mailMessages: { where: { direction: "INBOUND" }, select: { fromName: true, fromAddress: true }, take: 1 },
      attachments: { select: { fileName: true }, orderBy: { createdAt: "asc" } },
    },
  });
  if (comments.length === 0) return "";
  const t = LABEL[input.language];
  const items = comments.map((c) => {
    const inbound = c.mailMessages[0];
    const author =
      c.authorType === "CONTACT"
        ? (c.authorContact ? [c.authorContact.firstName, c.authorContact.lastName].filter(Boolean).join(" ") : null) || inbound?.fromName || inbound?.fromAddress || "Kunde"
        : (c.authorUser?.name ?? "xperteer Support");
    const files = c.attachments.length ? `<p style="margin:6px 0 0;font-size:9pt;color:#6b7280">${escapeHtml(t.attachments)}: ${escapeHtml(c.attachments.map((a) => a.fileName).join(", "))}</p>` : "";
    return [
      `<p style="margin:14px 0 4px;font-size:9pt;color:#57606a"><strong>${escapeHtml(author)}</strong> · ${escapeHtml(formatWhen(c.createdAt, input.language))}</p>`,
      `<blockquote style="margin:0;padding:0 0 0 10px;border-left:3px solid #d0d7de;color:#57606a">${bodyOf(c.bodyHtml, input.language)}${files}</blockquote>`,
    ].join("");
  });
  return `<div data-servicedesk-history="" style="margin-top:28px;border-top:1px solid #d0d7de;padding-top:8px"><p style="margin:0;font-size:9pt;color:#6b7280">${escapeHtml(t.title(`${env().MAIL_TICKET_TAG}-${input.ticketNumber}`))}</p>${items.join("")}</div>`;
}
