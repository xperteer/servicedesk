import type { Lang } from "@/lib/language";

/**
 * Einheitliches Erscheinungsbild aller E-Mails des ServiceDesk (docs/MAIL.md, „Erscheinungsbild“): eine Schrift, eine
 * Farbpalette, ein Kopf mit Logo, ein Knopf, ein Fuß mit den Pflichtangaben. Reine Textbausteine mit Inline-Stilen
 * und Tabellen – nur das stellen Outlook und Webmailer zuverlässig dar. Keine Abhängigkeiten, damit Server und
 * Vorschau dieselben Bausteine nutzen.
 */

export const MAIL_FONT = "'Segoe UI',Arial,Helvetica,sans-serif";
/** Dunkelblau des Logos: Überschriften, Namen. */
export const MAIL_NAVY = "#2f3a81";
/** Hellblau des Logos: Knöpfe, Links, Akzentlinie. */
export const MAIL_BLUE = "#0089d3";
export const MAIL_INK = "#1f2933";
export const MAIL_SOFT = "#3b4252";
export const MAIL_MUTED = "#6b7280";
export const MAIL_LINE = "#e1e5ea";
/** Breite automatischer E-Mails – lange Zeilen lesen sich schlecht. */
export const MAIL_WIDTH = 640;

/** Eingebettetes Logo (`cid:`); die Datei liegt unter public/brand. */
export const MAIL_LOGO_CID = "sd-signature-logo";

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Pflichtangaben der Gesellschaft (§ 35a GmbHG) – im Fuß jeder automatischen E-Mail und in der Signatur-Vorlage. */
export const COMPANY_LEGAL_LINES = ["xperteer GmbH | Am Sportplatz 24, 41844 Wegberg | Geschäftsführer: Dipl.-Wirt.-Inf. Sebastian Jackels", "Handelsregister: Amtsgericht Mönchengladbach, HRB 23231 | USt-IdNr.: DE453297289"] as const;

/** Grußformel automatischer E-Mails – sie kommen vom Team, nicht von einer Person. */
export const TEAM_CLOSING_HTML: Record<Lang, string> = {
  DE: "<p>Mit freundlichen Grüßen<br>Ihr xperteer Support</p>",
  EN: "<p>Kind regards<br>Your xperteer Support</p>",
};

export const mailText = {
  body: `font-family:${MAIL_FONT};font-size:11pt;line-height:1.5;color:${MAIL_INK}`,
  small: `font-family:${MAIL_FONT};font-size:9.5pt;line-height:1.5;color:${MAIL_MUTED}`,
  legal: `font-family:${MAIL_FONT};font-size:8pt;line-height:1.45;color:#8a93a3`,
};

/** Absatz im Fließtext; `small` für Hinweise unter dem eigentlichen Inhalt. Der Text wird maskiert. */
export function mailParagraph(text: string, kind: "body" | "small" = "body", marginBottom = 14): string {
  return `<p style="margin:0 0 ${marginBottom}px 0;${mailText[kind]}">${escapeHtml(text)}</p>`;
}

/** Überschrift einer Benachrichtigung. */
export function mailHeading(text: string): string {
  return `<p style="margin:0 0 6px 0;font-family:${MAIL_FONT};font-size:13pt;line-height:1.35;font-weight:600;color:${MAIL_NAVY}">${escapeHtml(text)}</p>`;
}

/** Der eine Knopf aller E-Mails: Markenblau, als Tabellenzelle (Outlook kennt keine runden Ecken an Links). */
export function mailButton(href: string, label: string): string {
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;margin:4px 0 18px 0"><tr>` +
    `<td bgcolor="${MAIL_BLUE}" style="background-color:${MAIL_BLUE};border-radius:6px;padding:0">` +
    `<a href="${escapeHtml(href)}" style="display:inline-block;padding:11px 22px;font-family:${MAIL_FONT};font-size:11pt;font-weight:600;color:#ffffff;text-decoration:none">${escapeHtml(label)}</a>` +
    `</td></tr></table>`
  );
}

/** Textlink in Markenblau. */
export function mailLink(href: string, label: string): string {
  return `<a href="${escapeHtml(href)}" style="color:${MAIL_BLUE};text-decoration:none">${escapeHtml(label)}</a>`;
}

/** Kopf: Logo (ohne Datei der Schriftzug), daneben „ServiceDesk“, darunter eine feine Linie. */
export function mailBrandHeader(logoAvailable: boolean): string {
  const mark = logoAvailable
    ? `<img src="cid:${MAIL_LOGO_CID}" alt="xperteer" width="150" height="30" style="display:block;border:0;outline:none;width:150px;height:30px">`
    : `<span style="font-family:${MAIL_FONT};font-size:15pt;font-weight:700;letter-spacing:2px;color:${MAIL_NAVY}">XPERTEER</span>`;
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;margin:0 0 18px 0"><tr><td style="padding:0 0 12px 0;border-bottom:1px solid ${MAIL_LINE}">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tr>` +
    `<td style="padding:0;vertical-align:middle">${mark}</td>` +
    `<td style="padding:0 0 0 12px;vertical-align:middle"><span style="display:inline-block;border-left:1px solid #c9d0da;padding:2px 0 2px 12px;font-family:${MAIL_FONT};font-size:13pt;font-weight:600;color:${MAIL_NAVY}">ServiceDesk</span></td>` +
    `</tr></table></td></tr></table>`
  );
}

/** Fuß: Pflichtangaben, klein und grau, über einer feinen Linie. `note`: Hinweis darüber (z. B. „automatisch gesendet“). */
export function mailLegalFooter(note?: string): string {
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;margin:22px 0 0 0"><tr><td style="padding:10px 0 0 0;border-top:1px solid ${MAIL_LINE};${mailText.legal}">` +
    (note ? `${escapeHtml(note)}<br><br>` : "") +
    COMPANY_LEGAL_LINES.map(escapeHtml).join("<br>") +
    `</td></tr></table>`
  );
}

/** Rahmen automatischer E-Mails: feste Breite, Kopf mit Logo, Inhalt, Fuß mit Pflichtangaben. */
export function mailFrame(innerHtml: string, options: { logoAvailable: boolean; footerNote?: string }): string {
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="${MAIL_WIDTH}" style="border-collapse:collapse;width:100%;max-width:${MAIL_WIDTH}px"><tr><td style="padding:0;${mailText.body}">` +
    mailBrandHeader(options.logoAvailable) +
    innerHtml +
    mailLegalFooter(options.footerNote) +
    `</td></tr></table>`
  );
}

/** Vollständiges HTML-Dokument; Links erhalten überall das Markenblau. */
export function mailDocument(fragmentHtml: string): string {
  return (
    `<!DOCTYPE html><html><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"><meta name="color-scheme" content="light"><style>a{color:${MAIL_BLUE}}</style></head>` +
    `<body style="${mailText.body}">${fragmentHtml}</body></html>`
  );
}
