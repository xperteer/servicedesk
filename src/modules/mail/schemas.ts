import { z } from "zod";
import { normalizeAddress } from "./addresses";

/** Eingabeschemata des E-Mail-Moduls – gemeinsam für API, Services und Oberfläche. */

const id = z.string().min(1).max(64);
/** Text, der leer sein darf: "" und null werden als null gespeichert. */
const optionalText = (max: number) => z.string().trim().max(max).nullable().transform((v) => (v ? v : null));

export const triageStatusSchema = z.enum(["UNASSIGNED", "IGNORED", "FAILED"]);
export type TriageStatus = z.infer<typeof triageStatusSchema>;

export const listInboxQuerySchema = z.object({
  status: triageStatusSchema.default("UNASSIGNED"),
  cursor: id.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const outboundStatusSchema = z.enum(["FAILED", "QUEUED", "SENDING", "SENT"]);

/** Ausgehende E-Mails im eigenen Kundenumfang; Standard: fehlgeschlagene. */
export const listOutboxQuerySchema = z.object({
  status: outboundStatusSchema.default("FAILED"),
  cursor: id.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/**
 * Zuordnung einer nicht zugeordneten E-Mail: entweder zu einem bestehenden Ticket (`ticketId` – interne ID oder
 * Ticketnummer) oder zu einem Kunden, für den ein neues Ticket entsteht.
 */
export const assignMailSchema = z.union([
  z.strictObject({ ticketId: id }),
  z
    .strictObject({
      organizationId: id,
      /** Vorhandener Ansprechpartner des Kunden als Verfasser. */
      contactId: id.optional(),
      /** Neuen Ansprechpartner mit der Absenderadresse anlegen. */
      newContact: z
        .strictObject({
          firstName: optionalText(100).optional(),
          lastName: z.string().trim().min(1, "Nachname fehlt.").max(100),
          phone: optionalText(50).optional(),
          mobile: optionalText(50).optional(),
          position: optionalText(100).optional(),
        })
        .optional(),
      /** Domain des Absenders beim Kunden hinterlegen, damit künftige E-Mails automatisch zugeordnet werden. */
      addDomain: z.boolean().optional(),
    })
    .refine((v) => !(v.contactId && v.newContact), { message: "Entweder einen vorhandenen Ansprechpartner wählen oder einen neuen anlegen – nicht beides.", path: ["newContact"] }),
]);
export type AssignMailInput = z.input<typeof assignMailSchema>;

export const ignoreMailSchema = z.object({ reason: z.string().trim().max(200).optional() });

export const mailSettingsSchema = z
  .object({
    displayName: optionalText(120),
    /** HTML der Signatur; Platzhalter {{agent.name}} und {{agent.email}}. Leer = keine Signatur. */
    signatureHtml: z.string().max(20_000).nullable(),
    /** false = Anbindung pausiert: kein Abruf, kein Versand; vorgemerkte E-Mails bleiben liegen. */
    isActive: z.boolean(),
    /** Automatische Eingangsbestätigung für neue Tickets aus E-Mails. Einschalten setzt einen Text voraus. */
    acknowledgementEnabled: z.boolean(),
    /** HTML der Eingangsbestätigung; Platzhalter {{ticket.number}}, {{ticket.subject}}, {{contact.name}}. Leer = kein Text. */
    acknowledgementHtml: z.string().max(20_000).nullable(),
    /** Eingangsbestätigung auch für Tickets aus E-Mails, die ein Mitarbeiter weitergeleitet hat (Standard: aus). */
    acknowledgeStaffForwards: z.boolean(),
    /** Bisherigen öffentlichen Verlauf als Zitat unter Antworten anhängen (Standard: an). */
    quoteHistory: z.boolean(),
    /** Englische Fassungen (optional; leer = es gilt die deutsche). */
    signatureHtmlEn: z.string().max(20_000).nullable(),
    acknowledgementHtmlEn: z.string().max(20_000).nullable(),
  })
  .partial();
export type MailSettingsInput = z.input<typeof mailSettingsSchema>;

// Felder ohne `.default()` – sie werden auch für Teiländerungen genutzt.
const replyTemplateFields = {
  name: z.string().trim().min(2).max(120),
  bodyHtml: z.string().min(1).max(100_000),
  /** Englische Fassung (optional; leer oder null = keine, dann gilt die deutsche). */
  bodyHtmlEn: z.string().max(100_000).nullable(),
  isActive: z.boolean(),
  sortOrder: z.number().int().min(0).max(10_000),
};
export const replyTemplateSchema = z.object(replyTemplateFields).partial().required({ name: true, bodyHtml: true });
export const updateReplyTemplateSchema = z.object(replyTemplateFields).partial();
export type ReplyTemplateInput = z.input<typeof replyTemplateSchema>;

// Weiterleitungsziele (Dritte, z. B. „SAP Support“) – ohne `.default()`, auch für Teiländerungen.
const forwardTargetFields = {
  name: z.string().trim().min(2).max(120),
  address: z
    .string()
    .trim()
    .max(254)
    .transform((value, ctx) => {
      const address = normalizeAddress(value);
      if (!address) {
        ctx.addIssue({ code: "custom", message: `„${value.slice(0, 100)}“ ist keine gültige E-Mail-Adresse.` });
        return z.NEVER;
      }
      return address;
    }),
  description: optionalText(300),
  isActive: z.boolean(),
  sortOrder: z.number().int().min(0).max(10_000),
};
export const forwardTargetSchema = z.object(forwardTargetFields).partial().required({ name: true, address: true });
export const updateForwardTargetSchema = z.object(forwardTargetFields).partial();
export type ForwardTargetInput = z.input<typeof forwardTargetSchema>;
