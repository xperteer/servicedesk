import { z } from "zod";
import { ContractStatus, Language, QuotaPeriod, RoundingMode } from "@/generated/prisma/enums";

const id = z.string().min(1).max(64);
/** Text, der leer sein darf: "" und null werden als null gespeichert. */
const optionalText = (max: number) => z.string().trim().max(max).nullable().transform((v) => (v ? v : null));
const cents = z.number().int().min(0).max(100_000_00);
const domain = z.string().trim().toLowerCase().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/, "Ungültige Domain");

// Hinweis: In Zod 4 greifen `.default()`-Werte auch in `.partial()`-Schemata. Felder, die für
// Teiländerungen (PATCH) verwendet werden, haben deshalb bewusst keine Standardwerte –
// fehlende Felder bleiben `undefined` und werden von der Datenbank bzw. Prisma nicht angefasst.
const organizationFields = {
  name: z.string().trim().min(2, "Der Name muss mindestens 2 Zeichen haben.").max(200),
  customerNumber: optionalText(50),
  domains: z.array(domain).max(20),
  website: optionalText(200),
  phone: optionalText(50),
  address: optionalText(500),
  notes: optionalText(5000),
  technicalNotes: optionalText(20_000),
  defaultHourlyRateCents: cents.nullable(),
  isActive: z.boolean(),
  /** VIP-Kunde – Bedingung „VIP-Kunde“ in Regeln (docs/AUTOMATIONEN.md). */
  isVip: z.boolean(),
  /** Keine Zufriedenheitsumfragen an Ansprechpartner dieses Kunden (docs/AUSWERTUNG.md). */
  surveyOptOut: z.boolean(),
  /** Standardsprache der Kundenkommunikation (E-Mails, Kundenportal) für Ansprechpartner ohne eigene Sprache. */
  defaultLanguage: z.enum(Language),
};
export const organizationSchema = z.object(organizationFields).partial().required({ name: true });
export const updateOrganizationSchema = z.object(organizationFields).partial();
export type OrganizationInput = z.input<typeof organizationSchema>;

const contactFields = {
  /** Anrede für die Vorbelegung der Antworten; null = ohne. */
  salutation: z.enum(["MR", "MS"]).nullable(),
  firstName: optionalText(100),
  lastName: z.string().trim().min(1, "Nachname fehlt.").max(100),
  email: z.union([z.literal(""), z.email("Ungültige E-Mail-Adresse")]).nullable().transform((v) => (v ? v.toLowerCase() : null)),
  phone: optionalText(50),
  mobile: optionalText(50),
  position: optionalText(100),
  notes: optionalText(2000),
  isPrimary: z.boolean(),
  isActive: z.boolean(),
  /** Kundenportal (docs/PORTAL.md): Anmeldung erlaubt; sieht alle Tickets der Firma statt nur eigener. */
  portalAccess: z.boolean(),
  portalSeesAllCompanyTickets: z.boolean(),
  /** Sprache für E-Mails und Kundenportal; null = Standardsprache des Kunden. */
  language: z.enum(Language).nullable(),
};
export const contactSchema = z.object(contactFields).partial().required({ lastName: true });
export const updateContactSchema = z.object(contactFields).partial();
export type ContactInput = z.input<typeof contactSchema>;

export const contractSchema = z
  .object({
    name: z.string().trim().min(2).max(200),
    contractNumber: optionalText(50).optional().transform((v) => v ?? null),
    status: z.enum(ContractStatus).default("ACTIVE"),
    validFrom: z.iso.date(),
    validTo: z.iso.date().nullish().transform((v) => v ?? null),
    slaPolicyId: id.nullish().transform((v) => v ?? null),
    hourlyRateCents: cents,
    includedMinutes: z.number().int().min(0).max(1_000_000).nullish().transform((v) => v ?? null),
    quotaPeriod: z.enum(QuotaPeriod).default("NONE"),
    roundingMode: z.enum(RoundingMode).default("UP"),
    roundingIncrementMinutes: z.number().int().min(1).max(240).default(15),
    minimumMinutes: z.number().int().min(0).max(480).default(0),
    isDefault: z.boolean().default(false),
    notes: optionalText(5000).optional().transform((v) => v ?? null),
    rates: z.array(z.object({ serviceTypeId: id, hourlyRateCents: cents })).max(50).default([]),
  })
  .refine((c) => !c.validTo || c.validTo >= c.validFrom, { message: "Das Vertragsende liegt vor dem Beginn.", path: ["validTo"] })
  .refine((c) => (c.includedMinutes == null) === (c.quotaPeriod === "NONE"), { message: "Kontingent und Periode müssen zusammen angegeben werden.", path: ["quotaPeriod"] });
export type ContractInput = z.input<typeof contractSchema>;

export const listOrganizationsQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  includeInactive: z.enum(["true", "false"]).optional().transform((v) => v === "true"),
});
