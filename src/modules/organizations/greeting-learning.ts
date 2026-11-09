import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { NotFoundError } from "@/lib/errors";
import { learnGreeting, type LearnedGreeting, type Salutation } from "@/lib/greeting";
import { assertCan, assertOrgAccess } from "@/modules/auth/permissions";
import { updateContact } from "./service";

/**
 * Anrede aus früheren Antworten (docs/MAIL.md, „Anrede“): Wie haben Mitarbeiter diesen Ansprechpartner bisher
 * angesprochen? Grundlage sind die öffentlichen Antworten der Mitarbeiter in Tickets, deren Ansprechpartner er ist.
 *  - Antwortfenster: die gelernte Anrede („Hallo Anna,“) geht der aus Frau/Herr gebildeten vor.
 *  - Ansprechpartner ohne Anrede: Frau/Herr wird vorgeschlagen, einzeln oder gesammelt in der Verwaltung.
 */

/** So viele jüngste Antworten je Ansprechpartner reichen für ein klares Bild. */
const PER_CONTACT = 30;
/** Anfang der Antwort, der für die Anrede gelesen wird. */
const HEAD_CHARS = 200;

export async function learnedGreetingFor(contact: { id: string; firstName: string | null; lastName: string }): Promise<LearnedGreeting> {
  const rows = await prisma.$queryRaw<{ text: string }[]>`
    SELECT left(c."bodyText", ${HEAD_CHARS}) AS "text"
    FROM "Comment" c JOIN "Ticket" t ON t."id" = c."ticketId"
    WHERE t."contactId" = ${contact.id} AND c."authorType" = 'AGENT' AND c."visibility" = 'PUBLIC'
    ORDER BY c."createdAt" DESC
    LIMIT ${PER_CONTACT}`;
  return learnGreeting(
    rows.map((r) => r.text),
    contact,
  );
}

/** Formular des Ansprechpartners: Vorschlag für Frau/Herr und die bisher verwendete Anrede. */
export async function getContactGreetingSuggestion(ctx: Ctx, contactId: string) {
  assertCan(ctx, "customer.read");
  const contact = await prisma.contact.findUnique({ where: { id: contactId }, select: { id: true, organizationId: true, firstName: true, lastName: true } });
  if (!contact) throw new NotFoundError("Ansprechpartner");
  assertOrgAccess(ctx, contact.organizationId, "Ansprechpartner");
  return learnedGreetingFor(contact);
}

export type SalutationSuggestion = {
  contactId: string;
  name: string;
  email: string | null;
  organization: { id: string; name: string };
  salutation: Salutation;
  /** Beispiel der bisher verwendeten Anrede. */
  example: string | null;
  basedOn: number;
};

/**
 * Verwaltung → E-Mail → „Anrede in Antworten“: Ansprechpartner ohne Anrede, für die frühere Antworten Frau/Herr
 * nahelegen (höchstens 500, mit den meisten Belegen zuerst).
 */
export async function listSalutationSuggestions(ctx: Ctx): Promise<{ suggestions: SalutationSuggestion[]; checked: number }> {
  assertCan(ctx, "customer.write");
  const scope = ctx.scope.kind === "all" ? Prisma.empty : Prisma.sql`AND t."organizationId" IN (${Prisma.join(ctx.scope.organizationIds.length ? ctx.scope.organizationIds : ["-"])})`;
  const rows = await prisma.$queryRaw<{ contactId: string; text: string }[]>`
    SELECT t."contactId" AS "contactId", left(c."bodyText", ${HEAD_CHARS}) AS "text"
    FROM "Comment" c
    JOIN "Ticket" t ON t."id" = c."ticketId"
    JOIN "Contact" ct ON ct."id" = t."contactId"
    WHERE c."authorType" = 'AGENT' AND c."visibility" = 'PUBLIC' AND ct."salutation" IS NULL AND ct."isActive" = true
      AND c."createdAt" > now() - interval '730 days' ${scope}
    ORDER BY c."createdAt" DESC
    LIMIT 20000`;
  const byContact = new Map<string, string[]>();
  for (const r of rows) {
    const list = byContact.get(r.contactId) ?? [];
    if (list.length < PER_CONTACT) list.push(r.text);
    byContact.set(r.contactId, list);
  }
  const contacts = await prisma.contact.findMany({
    where: { id: { in: [...byContact.keys()] } },
    select: { id: true, firstName: true, lastName: true, email: true, organization: { select: { id: true, name: true } } },
  });
  const suggestions: SalutationSuggestion[] = [];
  for (const c of contacts) {
    const learned = learnGreeting(byContact.get(c.id) ?? [], c);
    if (!learned.salutation) continue;
    suggestions.push({
      contactId: c.id,
      name: [c.firstName, c.lastName].filter(Boolean).join(" "),
      email: c.email,
      organization: c.organization,
      salutation: learned.salutation,
      example: learned.greeting.DE ?? learned.greeting.EN,
      basedOn: learned.basedOn,
    });
  }
  suggestions.sort((a, b) => b.basedOn - a.basedOn || a.organization.name.localeCompare(b.organization.name, "de") || a.name.localeCompare(b.name, "de"));
  return { suggestions: suggestions.slice(0, 500), checked: byContact.size };
}

export const applySalutationsSchema = z.object({
  items: z
    .array(z.object({ contactId: z.string().min(1).max(64), salutation: z.enum(["MR", "MS"]) }))
    .min(1)
    .max(500),
});

/** Vorschläge übernehmen – je Ansprechpartner wie eine Änderung im Formular (Rechte, Audit). Gesetzte Anreden bleiben. */
export async function applySalutations(ctx: Ctx, input: z.output<typeof applySalutationsSchema>): Promise<{ updated: number; skipped: number }> {
  assertCan(ctx, "customer.write");
  let updated = 0;
  let skipped = 0;
  for (const item of input.items) {
    const current = await prisma.contact.findUnique({ where: { id: item.contactId }, select: { salutation: true } });
    if (!current || current.salutation) {
      skipped++;
      continue;
    }
    await updateContact(ctx, item.contactId, { salutation: item.salutation });
    updated++;
  }
  return { updated, skipped };
}
