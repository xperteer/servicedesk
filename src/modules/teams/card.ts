import { PRIORITY_LABEL } from "@/lib/labels";
import type { TicketPriority } from "@/generated/prisma/enums";

/**
 * Inhalt der Teams-Meldungen als Adaptive Card. Bewusst knapp: Ticketnummer, Kunde, Betreff, Priorität, Eingang und
 * Link. Keine Nachrichtentexte – die Nachricht wird im ServiceDesk gelesen (docs/TEAMS.md).
 */

export type TeamsCard = { type: "message"; attachments: { contentType: string; contentUrl: null; content: Record<string, unknown> }[] };

const CARD_VERSION = "1.4";
const SUBJECT_MAX = 160;

/** Steuerzeichen entfernen und Länge begrenzen – der Betreff kommt von außen. */
function clean(text: string, max: number): string {
  const plain = text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain;
}

function envelope(body: unknown[], actions: unknown[]): TeamsCard {
  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        contentUrl: null,
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: CARD_VERSION,
          body,
          actions,
        },
      },
    ],
  };
}

export const CHANNEL_LABEL: Record<"EMAIL" | "PORTAL", string> = { EMAIL: "E-Mail", PORTAL: "Kundenportal" };

export function newTicketCard(input: { number: number; subject: string; organization: string; contact: string | null; priority: TicketPriority; channel: "EMAIL" | "PORTAL"; url: string }): TeamsCard {
  const facts = [
    { title: "Kunde", value: clean(input.organization, 120) },
    ...(input.contact ? [{ title: "Von", value: clean(input.contact, 120) }] : []),
    { title: "Betreff", value: clean(input.subject, SUBJECT_MAX) },
    { title: "Priorität", value: PRIORITY_LABEL[input.priority] },
    { title: "Eingang", value: CHANNEL_LABEL[input.channel] },
  ];
  return envelope(
    [
      { type: "TextBlock", text: `Neues Ticket #${input.number}`, weight: "Bolder", size: "Medium", wrap: true },
      { type: "FactSet", facts },
    ],
    [{ type: "Action.OpenUrl", title: "Ticket öffnen", url: input.url }],
  );
}

export function testCard(url: string): TeamsCard {
  return envelope(
    [
      { type: "TextBlock", text: "Verbindungstest", weight: "Bolder", size: "Medium", wrap: true },
      { type: "TextBlock", text: "Der ServiceDesk kann in diesen Kanal schreiben. Neue Tickets aus E-Mail und Kundenportal werden hier gemeldet.", wrap: true },
    ],
    [{ type: "Action.OpenUrl", title: "ServiceDesk öffnen", url }],
  );
}
