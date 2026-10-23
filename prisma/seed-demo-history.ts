/**
 * DEMO-DATEN – Verlauf der letzten 90 Tage für die Auswertung (docs/AUSWERTUNG.md). Nur für Entwicklung, Tests und
 * Vorführungen; aufgerufen von seed-demo.ts (abschaltbar mit SEED_DEMO_HISTORY=0). Nie in einer Migration.
 *
 * Erzeugt über die normalen Dienste (Status, SLA, Audit, Wiederöffnungen wie im Betrieb) gelöste, geschlossene und
 * einige offene Tickets mit Antworten, Zeitbuchungen und Bewertungen. Ein fester Startwert macht den Verlauf
 * wiederholbar.
 */
import { DateTime } from "luxon";
import type { SatisfactionRating, TicketChannel, TicketPriority } from "../src/generated/prisma/enums";
import type { Ctx } from "../src/lib/context";
import { prisma } from "../src/lib/db";
import { textToHtml } from "../src/lib/html";
import { processTicketMetrics } from "../src/modules/reports/metrics";
import { createCommentSchema, createTicketSchema } from "../src/modules/tickets/schemas";
import { addComment, createTicket, updateTicket } from "../src/modules/tickets/service";
import { surveyExpiry } from "../src/modules/survey/policy";
import { createTimeEntry, setApproval } from "../src/modules/time/service";

const ZONE = "Europe/Berlin";

/** Kleiner deterministischer Zufallsgenerator (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TOPICS: { subject: string; body: string; category: string; type: string }[] = [
  { subject: "Lieferschein druckt ohne Chargennummern", body: "Seit heute fehlen auf den Lieferscheinen die Chargennummern. Bitte prüfen.", category: "SAP Business One", type: "Support" },
  { subject: "Zahlungsassistent bricht mit Fehlermeldung ab", body: "Der Zahlungsassistent bricht bei der SEPA-Datei mit „Ungültiger Wert“ ab.", category: "SAP Business One", type: "Support" },
  { subject: "Neuer Mitarbeiter braucht SAP-Lizenz", body: "Ab Montag fängt Frau Kraus an – bitte Benutzer und Lizenz einrichten.", category: "SAP Business One", type: "Fernwartung" },
  { subject: "Preisliste wird im Auftrag nicht gezogen", body: "Für den Kunden 20431 wird die Sonderpreisliste nicht übernommen.", category: "SAP Business One", type: "Support" },
  { subject: "Bericht Offene Posten sehr langsam", body: "Der OP-Bericht braucht seit dem Monatswechsel mehrere Minuten.", category: "SAP HANA", type: "Support" },
  { subject: "Backup-Job meldet Warnung", body: "Die nächtliche Sicherung der Datenbank endete mit einer Warnung.", category: "SQL Server", type: "Fernwartung" },
  { subject: "EDI: DESADV wird vom Partner abgelehnt", body: "Der Großhändler lehnt unsere Lieferavise seit gestern ab (Segment CPS).", category: "EDI", type: "Support" },
  { subject: "Webshop-Bestellungen kommen nicht an", body: "Seit 9 Uhr landen keine Webshop-Aufträge mehr in SAP.", category: "Service Layer / DI API", type: "Support" },
  { subject: "B1if-Szenario hängt", body: "Das Szenario für den Artikelabgleich läuft nicht mehr durch.", category: "B1if / Integration", type: "Entwicklung" },
  { subject: "Outlook verbindet sich nicht mit dem Postfach", body: "Zwei Kolleginnen bekommen keine E-Mails mehr in Outlook.", category: "Microsoft 365 / Azure", type: "Fernwartung" },
  { subject: "Teams-Telefonie: Weiterleitung einrichten", body: "Bitte die Rufumleitung der Zentrale auf die Gruppe Vertrieb einstellen.", category: "Microsoft 365 / Azure", type: "Support" },
  { subject: "Etikettendruck: falsches Format", body: "Das Add-on druckt die Etiketten seit dem Update im falschen Format.", category: "Entwicklung", type: "Entwicklung" },
  { subject: "Formular Rechnung anpassen", body: "Bitte das Bankkonto im Fuß der Rechnung austauschen.", category: "Entwicklung", type: "Entwicklung" },
  { subject: "Frage zur Inventurbuchung", body: "Wie buchen wir die Inventurdifferenzen am besten zum Jahresende?", category: "SAP Business One", type: "Beratung" },
  { subject: "Drucker im Lager druckt nicht", body: "Der Etikettendrucker im Lager reagiert nicht mehr.", category: "Sonstiges", type: "Fernwartung" },
];

const FEEDBACK: Record<SatisfactionRating, string[]> = {
  SATISFIED: ["Sehr schnelle Hilfe, vielen Dank!", "Top – hat sofort wieder funktioniert.", "Freundlich und kompetent wie immer.", "Danke für die gute Erklärung."],
  NEUTRAL: ["Hat geklappt, aber es hat etwas gedauert.", "In Ordnung."],
  UNSATISFIED: ["Wir mussten mehrfach nachfragen.", "Das Problem ist leider wieder aufgetreten.", "Die Lösung hat zu lange gedauert."],
};

/** Uhrzeit (Berlin) vor `daysAgo` Tagen. */
function at(daysAgo: number, hour: number, minute: number, now: DateTime): DateTime {
  return now.minus({ days: daysAgo }).set({ hour, minute, second: 0, millisecond: 0 });
}

/** Zeitpunkt + Stunden, ins nächste Werktags-Zeitfenster (8–17 Uhr) verschoben – so antworten echte Teams. */
function businessLater(start: DateTime, hours: number): DateTime {
  let t = start.plus({ minutes: Math.round(hours * 60) });
  for (let i = 0; i < 10; i++) {
    if (t.weekday >= 6) t = t.plus({ days: 8 - t.weekday }).set({ hour: 8, minute: 15 + (t.minute % 30) });
    else if (t.hour < 8) t = t.set({ hour: 8, minute: 10 + (t.minute % 40) });
    else if (t.hour >= 17) t = t.plus({ days: 1 }).set({ hour: 8, minute: 20 + (t.minute % 30) });
    else break;
  }
  return t;
}

export async function seedDemoHistory(input: {
  ctxOf: (who: "admin" | "agent") => Ctx;
  orgIds: Map<string, string>;
  contactIds: Map<string, string>;
  days?: number;
}): Promise<{ tickets: number; surveys: number }> {
  const random = rng(20261024);
  const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]!;
  const now = DateTime.now().setZone(ZONE);
  const limit = now.minus({ minutes: 30 });
  const [categories, serviceTypes] = await Promise.all([prisma.category.findMany(), prisma.serviceType.findMany()]);
  const categoryId = (name: string) => categories.find((c) => c.name === name)?.id ?? null;
  const serviceTypeId = (name: string) => serviceTypes.find((s) => s.name === name)!.id;

  // Kunden mit Gewicht (Häufigkeit) und ihren Ansprechpartnern.
  const orgs: { key: string; weight: number; contacts: string[] }[] = [
    { key: "mueller", weight: 5, contacts: ["mueller_weber", "mueller_koch"] },
    { key: "alpenblick", weight: 4, contacts: ["alpenblick_huber", "alpenblick_yilmaz"] },
    { key: "nordwind", weight: 3, contacts: ["nordwind_petersen", "nordwind_lange"] },
    { key: "hansen", weight: 2, contacts: ["hansen_nielsen"] },
    { key: "schmitt", weight: 1, contacts: ["schmitt_schmitt"] },
  ];
  const weighted = orgs.flatMap((o) => Array.from({ length: o.weight }, () => o));
  const channels: TicketChannel[] = ["EMAIL", "EMAIL", "EMAIL", "EMAIL", "EMAIL", "PHONE", "PHONE", "PORTAL", "PORTAL", "MANUAL"];
  const priorities: TicketPriority[] = ["NORMAL", "NORMAL", "NORMAL", "NORMAL", "NORMAL", "LOW", "HIGH", "HIGH", "URGENT"];

  let tickets = 0;
  let surveys = 0;
  const ticketIds: string[] = [];
  for (let daysAgo = input.days ?? 90; daysAgo >= 1; daysAgo--) {
    const day = now.minus({ days: daysAgo });
    const weekend = day.weekday >= 6;
    if (weekend && random() > 0.15) continue;
    const count = weekend ? 1 : Math.round(1 + random() * 2.4 + (day.weekday === 1 ? 1 : 0));
    for (let i = 0; i < count; i++) {
      const topic = pick(TOPICS);
      const org = pick(weighted);
      const contact = pick(org.contacts);
      const who: "admin" | "agent" = random() < 0.55 ? "agent" : "admin";
      // Eingang: Spitzen am Vormittag und nach der Mittagspause
      const hour = weekend ? 10 + Math.floor(random() * 4) : pick([7, 8, 8, 9, 9, 9, 10, 10, 11, 11, 13, 14, 14, 15, 16, 17, 19]);
      const createdAt = at(daysAgo, hour, Math.floor(random() * 60), now);
      if (createdAt > limit) continue;
      const ctx = input.ctxOf(who);
      const ticket = await createTicket(
        ctx,
        createTicketSchema.parse({
          subject: topic.subject,
          descriptionHtml: textToHtml(topic.body),
          organizationId: input.orgIds.get(org.key)!,
          contactId: input.contactIds.get(contact)!,
          priority: pick(priorities),
          channel: pick(channels),
          categoryId: categoryId(topic.category),
          tags: [],
        }),
        createdAt.toJSDate(),
      );
      tickets++;
      ticketIds.push(ticket.id);
      // Erste Antwort: meist nach 0,3–5 Stunden, selten am nächsten Tag
      const firstReply = businessLater(createdAt, random() < 0.85 ? 0.3 + random() * 4.7 : 8 + random() * 16);
      if (firstReply > limit) continue;
      await addComment(ctx, ticket.id, createCommentSchema.parse({ kind: "PUBLIC_REPLY", bodyHtml: textToHtml("Vielen Dank, wir schauen uns das an und melden uns gleich wieder.") }), firstReply.toJSDate());

      // Rückfrage beim Kunden (pausiert die Lösungsfrist) in etwa jedem fünften Ticket
      let cursor = firstReply;
      if (random() < 0.2) {
        await updateTicket(ctx, ticket.id, { status: "PENDING" }, cursor.plus({ minutes: 2 }).toJSDate());
        cursor = businessLater(cursor, 4 + random() * 20);
        if (cursor > limit) continue;
        await addComment(ctx, ticket.id, createCommentSchema.parse({ kind: "CUSTOMER_MESSAGE", bodyHtml: textToHtml("Anbei die gewünschten Angaben.") }), cursor.toJSDate());
      }

      // Lösen: nach 1–40 Geschäftsstunden; die jüngsten Tickets bleiben teils offen
      const solveAt = businessLater(cursor, 1 + random() * (random() < 0.7 ? 10 : 40));
      if (solveAt > limit || (daysAgo < 4 && random() < 0.5)) continue;
      const minutes = pick([15, 15, 30, 30, 30, 45, 60, 60, 90]);
      const type = topic.type === "Support" && random() < 0.15 ? "Intern" : topic.type;
      const entry = await createTimeEntry(ctx, { ticketId: ticket.id, serviceTypeId: serviceTypeId(type), workDate: solveAt.toISODate()!, durationMinutes: minutes, description: "Analyse und Behebung" });
      if (daysAgo > 7) await setApproval(ctx, [entry.id], true);
      await updateTicket(ctx, ticket.id, { status: "SOLVED" }, solveAt.toJSDate());
      let solvedAt = solveAt;

      // Wiederöffnet in etwa jedem zwölften Fall: Der Kunde meldet sich, dann erneut gelöst
      if (random() < 0.08) {
        const back = businessLater(solveAt, 2 + random() * 20);
        if (back < limit) {
          await addComment(ctx, ticket.id, createCommentSchema.parse({ kind: "CUSTOMER_MESSAGE", bodyHtml: textToHtml("Leider tritt der Fehler wieder auf.") }), back.toJSDate());
          const again = businessLater(back, 1 + random() * 8);
          if (again < limit) {
            await updateTicket(ctx, ticket.id, { status: "SOLVED" }, again.toJSDate());
            solvedAt = again;
          }
        }
      }

      // Bewertung: ca. 60 % der Gelösten erhalten eine Umfrage, davon antworten gut zwei Drittel
      if (random() < 0.6) {
        const sentAt = solvedAt.plus({ minutes: 1 });
        const answered = random() < 0.7;
        const r = random();
        const rating: SatisfactionRating = r < 0.74 ? "SATISFIED" : r < 0.9 ? "NEUTRAL" : "UNSATISFIED";
        const respondedAt = businessLater(sentAt, 0.5 + random() * 30);
        const respond = answered && respondedAt < limit;
        await prisma.satisfactionSurvey.create({
          data: {
            ticketId: ticket.id,
            organizationId: input.orgIds.get(org.key)!,
            contactId: input.contactIds.get(contact)!,
            channel: random() < 0.8 ? "EMAIL" : "PORTAL",
            sentAt: sentAt.toJSDate(),
            expiresAt: surveyExpiry(sentAt.toJSDate()),
            ...(respond ? { rating, feedback: random() < 0.45 ? pick(FEEDBACK[rating]) : null, firstRespondedAt: respondedAt.toJSDate(), respondedAt: respondedAt.toJSDate() } : {}),
          },
        });
        surveys++;
      }

      // Nach 14 Tagen schließt der Worker gelöste Tickets.
      const closeAt = solvedAt.plus({ days: 14 });
      if (closeAt < limit) await updateTicket(ctx, ticket.id, { status: "CLOSED" }, closeAt.toJSDate());
    }
  }

  // Die Ereignisse des Verlaufs liegen in der Vergangenheit: nicht mehr verarbeiten (sonst arbeitete der Worker nach dem
  // Start erst Hunderte alter Ereignisse ab – Regeln, KI-Analysen, Benachrichtigungen zu längst erledigten Tickets).
  await prisma.outboxEvent.updateMany({ where: { aggregateId: { in: ticketIds }, processedAt: null }, data: { processedAt: new Date() } });

  // Geschäftsminuten für die Auswertung (sonst erst beim nächsten Lauf des Workers).
  for (let i = 0; i < 20 && (await processTicketMetrics(1000)) > 0; i++);
  return { tickets, surveys };
}
