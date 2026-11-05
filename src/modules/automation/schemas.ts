import { z } from "zod";
import { AutomationTrigger, TicketChannel, TicketPriority, TicketStatus } from "@/generated/prisma/enums";

/**
 * Eingabeschemata für Regeln und Makros (docs/AUTOMATIONEN.md) – gemeinsam für API, Services, Worker und Oberfläche.
 * Regeln speichern Auslöser-Einstellungen, Bedingungen und Aktionen als JSON; dieselben Schemata prüfen sie beim
 * Speichern und noch einmal vor jeder Ausführung (eine Regel aus einer älteren Version wird nie ungeprüft ausgeführt).
 */

const id = z.string().min(1).max(64);
const tagName = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(40)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N}_\-.]*$/u, "Tags dürfen nur Buchstaben, Ziffern, Punkt, Binde- und Unterstrich enthalten.");
/** Suchbegriff einer Wortliste („System steht“, „Produktionsstillstand“) – Groß- und Kleinschreibung zählt nicht. */
const phrase = z.string().trim().min(2, "Suchbegriffe brauchen mindestens 2 Zeichen.").max(100);
const html = z.string().max(100_000);

export const automationTriggerSchema = z.enum(AutomationTrigger);

// ───────────────────────────── Zeitbasierte Auslöser ─────────────────────────────

export const DURATION_UNITS = ["MINUTES", "HOURS", "DAYS", "BUSINESS_DAYS"] as const;
export const durationUnitSchema = z.enum(DURATION_UNITS);
export type DurationUnit = z.infer<typeof durationUnitSchema>;

const duration = { amount: z.number().int().min(1).max(10_000), unit: durationUnitSchema };

/** Status, auf die sich „Status … seit“ beziehen kann (geschlossene Tickets sind abgeschlossen). */
export const TIME_STATUSES = ["NEW", "OPEN", "PENDING", "WAITING_THIRD_PARTY", "ON_HOLD", "SOLVED"] as const satisfies readonly TicketStatus[];

export const timeTriggerSchema = z.discriminatedUnion("kind", [
  /** Status X seit … (z. B. „Wartet auf Kunde“ seit 3 Werktagen). Bezugspunkt: letzter Statuswechsel. */
  z.object({ kind: z.literal("STATUS_SINCE"), status: z.enum(TIME_STATUSES), ...duration }),
  /** Kunde wartet auf Antwort seit … (letzte Kundennachricht unbeantwortet). */
  z.object({ kind: z.literal("CUSTOMER_WAITING"), ...duration }),
  /** Ohne Antwort des Kunden seit … (letzte öffentliche Antwort des Teams unbeantwortet). */
  z.object({ kind: z.literal("NO_CUSTOMER_REPLY"), ...duration }),
  /** Keine Änderung am Ticket seit …. */
  z.object({ kind: z.literal("NO_ACTIVITY"), ...duration }),
  /** SLA-Frist (Reaktion oder Lösung) läuft in … ab. */
  z.object({ kind: z.literal("SLA_DUE_IN"), amount: z.number().int().min(1).max(10_080), unit: z.enum(["MINUTES", "HOURS"]) }),
  /** Wiedervorlage fällig. */
  z.object({ kind: z.literal("FOLLOW_UP_DUE") }),
]);
export type TimeTrigger = z.infer<typeof timeTriggerSchema>;

/** Felder, auf die „Ticket aktualisiert“ eingeschränkt werden kann (Namen wie im Audit-Log). */
export const UPDATE_FIELDS = ["status", "priority", "assigneeId", "categoryId", "tags", "contactId", "contractId", "dueAt", "followUpAt", "subject"] as const;

export const triggerConfigSchema = z.object({
  /** Nur „Ticket aktualisiert“: auslösen nur bei Änderung eines dieser Felder (leer = jede Änderung). */
  fields: z.array(z.enum(UPDATE_FIELDS)).max(UPDATE_FIELDS.length).optional(),
  /** Nur „Zeit seit … überschritten“. */
  time: timeTriggerSchema.optional(),
});
export type TriggerConfig = z.infer<typeof triggerConfigSchema>;

// ───────────────────────────── Bedingungen ─────────────────────────────

const inOps = z.enum(["in", "not_in"]);
const NO_VALUES = "Bitte für jede Bedingung mindestens einen Wert angeben.";

export const conditionSchema = z.discriminatedUnion("field", [
  z.object({ field: z.literal("organization"), op: inOps, values: z.array(id).min(1, NO_VALUES).max(200) }),
  /** Adresse des Ansprechpartners: genau diese Adressen bzw. Domains; „missing“ = kein Ansprechpartner mit Adresse. */
  z.object({ field: z.literal("contactEmail"), op: z.enum(["equals_any", "domain_any", "missing"]), values: z.array(z.string().trim().toLowerCase().min(1).max(254)).max(100).default([]) }),
  z.object({ field: z.literal("subject"), op: z.enum(["contains_any", "contains_none"]), values: z.array(phrase).min(1, NO_VALUES).max(50) }),
  /** Text der auslösenden Kundennachricht bzw. der Anfrage. */
  z.object({ field: z.literal("text"), op: z.enum(["contains_any", "contains_none"]), values: z.array(phrase).min(1, NO_VALUES).max(50) }),
  z.object({ field: z.literal("channel"), op: inOps, values: z.array(z.enum(TicketChannel)).min(1, NO_VALUES) }),
  z.object({ field: z.literal("status"), op: inOps, values: z.array(z.enum(TicketStatus)).min(1, NO_VALUES) }),
  z.object({ field: z.literal("priority"), op: inOps, values: z.array(z.enum(TicketPriority)).min(1, NO_VALUES) }),
  /** Kategorie-IDs sowie der Sonderwert „none“ (ohne Kategorie). */
  z.object({ field: z.literal("category"), op: inOps, values: z.array(id).min(1, NO_VALUES).max(100) }),
  z.object({ field: z.literal("tags"), op: z.enum(["has_any", "has_all", "has_none"]), values: z.array(tagName).min(1, NO_VALUES).max(30) }),
  z.object({ field: z.literal("assignee"), op: z.enum(["set", "empty", "in", "not_in"]), values: z.array(id).max(100).default([]) }),
  /** Supportvertrag: vorhanden, keiner, oder vorhanden mit einer dieser SLA-Richtlinien („Typ“). */
  z.object({ field: z.literal("contract"), op: z.enum(["exists", "none", "sla_in"]), values: z.array(id).max(50).default([]) }),
  /** Jetzt innerhalb der Geschäftszeit (SLA-Richtlinie des Tickets bzw. Standard-Richtlinie)? */
  z.object({ field: z.literal("businessHours"), op: z.literal("is"), value: z.boolean() }),
  z.object({ field: z.literal("vip"), op: z.literal("is"), value: z.boolean() }),
]);
export type Condition = z.infer<typeof conditionSchema>;
export type ConditionField = Condition["field"];

export const conditionsSchema = z.object({
  /** Alle müssen zutreffen. */
  all: z.array(conditionSchema).max(30).default([]),
  /** Mindestens eine muss zutreffen (leer = keine Einschränkung). */
  any: z.array(conditionSchema).max(30).default([]),
});
export type Conditions = z.infer<typeof conditionsSchema>;

// ───────────────────────────── Aktionen ─────────────────────────────

/** Status, die eine Regel setzen darf: nie „Neu“, nie „Geschlossen“; „Gelöst“ nur unter engen Voraussetzungen. */
/** „Gelöst“ und „Geschlossen“ nur mit Freigabe (`allowAutoSolve`) und nur bei „Wartet auf Kunde seit …“ bzw. „Gelöst seit …“. */
export const RULE_STATUSES = ["OPEN", "PENDING", "WAITING_THIRD_PARTY", "ON_HOLD", "SOLVED", "CLOSED"] as const satisfies readonly TicketStatus[];

export const ruleActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("SET_PRIORITY"), priority: z.enum(TicketPriority) }),
  z.object({ type: z.literal("SET_CATEGORY"), categoryId: id.nullable() }),
  z.object({ type: z.literal("ADD_TAGS"), tags: z.array(tagName).min(1, "Bitte mindestens einen Tag angeben.").max(10) }),
  z.object({ type: z.literal("REMOVE_TAGS"), tags: z.array(tagName).min(1, "Bitte mindestens einen Tag angeben.").max(10) }),
  /**
   * Bearbeiter: eine Person, reihum („Round-Robin“) oder gleichmäßig nach offenen Tickets – jeweils unter den aktiven
   * Mitarbeitern mit Zugriff auf den Kunden (`pool` schränkt auf bestimmte ein, leer = alle); oder Zuweisung entfernen.
   */
  z.object({ type: z.literal("ASSIGN"), mode: z.enum(["USER", "ROUND_ROBIN", "LEAST_OPEN", "UNASSIGN"]), userId: id.optional(), pool: z.array(id).max(50).default([]) }),
  z.object({ type: z.literal("SET_STATUS"), status: z.enum(RULE_STATUSES) }),
  z.object({ type: z.literal("ADD_NOTE"), bodyHtml: html.min(1, "Bitte den Text der Notiz angeben.") }),
  /** In-App-Benachrichtigung: an den Bearbeiter (ohne Bearbeiter: Administratoren) oder an bestimmte Mitarbeiter. */
  z.object({ type: z.literal("NOTIFY"), recipients: z.enum(["ASSIGNEE", "USERS"]), userIds: z.array(id).max(50).default([]), message: z.string().trim().max(200).default("") }),
  /** E-Mail an den Ansprechpartner des Tickets aus einer Antwortvorlage – nur zeitbasiert und nur mit Freigabe. */
  z.object({ type: z.literal("EMAIL_CUSTOMER"), templateId: z.string().min(1, "Bitte eine Antwortvorlage wählen.").max(64) }),
]);
export type RuleAction = z.infer<typeof ruleActionSchema>;
export type RuleActionType = RuleAction["type"];

const ruleFields = {
  name: z.string().trim().min(2, "Der Name muss mindestens 2 Zeichen haben.").max(120),
  description: z.string().trim().max(1000).nullable(),
  isActive: z.boolean(),
  trigger: automationTriggerSchema,
  triggerConfig: triggerConfigSchema,
  conditions: conditionsSchema,
  actions: z.array(ruleActionSchema).min(1, "Mindestens eine Aktion angeben.").max(20),
  allowCustomerEmail: z.boolean(),
  allowAutoSolve: z.boolean(),
};

/**
 * Fachliche Regeln einer Regel, die über die einzelnen Felder hinausgehen. Die Freigaben (`allowCustomerEmail`,
 * `allowAutoSolve`) sind bewusst KEINE Voraussetzung zum Speichern: Ohne Freigabe überspringt die Ausführung die
 * Aktion (sichtbar im Protokoll und im Test). So lassen sich Vorschläge speichern, ohne dass etwas hinausgeht.
 */
export function ruleIssues(rule: { trigger: AutomationTrigger; triggerConfig: TriggerConfig; actions: RuleAction[]; conditions?: Conditions }): { path: string; message: string }[] {
  const issues: { path: string; message: string }[] = [];
  const time = rule.triggerConfig.time;
  if (rule.trigger === "TIME_ELAPSED" && !time) issues.push({ path: "triggerConfig.time", message: "Für „Zeit seit … überschritten“ fehlt die Angabe, seit wann." });
  if (rule.trigger !== "TIME_ELAPSED" && time) issues.push({ path: "triggerConfig.time", message: "Eine Zeitangabe gibt es nur beim Auslöser „Zeit seit … überschritten“." });
  if (rule.trigger !== "TICKET_UPDATED" && rule.triggerConfig.fields?.length) issues.push({ path: "triggerConfig.fields", message: "Felder lassen sich nur beim Auslöser „Ticket aktualisiert“ auswählen." });
  const once = ["SET_PRIORITY", "SET_CATEGORY", "ASSIGN", "SET_STATUS", "EMAIL_CUSTOMER"] as const;
  for (const type of once) {
    if (rule.actions.filter((a) => a.type === type).length > 1) issues.push({ path: "actions", message: "Jede Art von Änderung (Priorität, Kategorie, Bearbeiter, Status, E-Mail) ist je Regel nur einmal möglich." });
  }
  rule.actions.forEach((action, index) => {
    const path = `actions.${index}`;
    if (action.type === "ASSIGN" && action.mode === "USER" && !action.userId) issues.push({ path, message: "Bitte den Mitarbeiter für die Zuweisung wählen." });
    if (action.type === "NOTIFY" && action.recipients === "USERS" && action.userIds.length === 0) issues.push({ path, message: "Bitte mindestens einen Mitarbeiter wählen, der benachrichtigt wird." });
    if (action.type === "EMAIL_CUSTOMER" && rule.trigger !== "TIME_ELAPSED") {
      issues.push({ path, message: "E-Mails an den Kunden sind nur bei zeitbasierten Regeln möglich (z. B. Erinnerung nach „Wartet auf Kunde“)." });
    }
    if (action.type === "SET_STATUS" && action.status === "CLOSED" && !(rule.trigger === "TIME_ELAPSED" && time?.kind === "STATUS_SINCE" && (time.status === "PENDING" || time.status === "SOLVED"))) {
      issues.push({ path, message: "„Geschlossen“ ist nur bei „Zeit seit … überschritten“ mit Status „Wartet auf Kunde“ oder „Gelöst“ möglich." });
    }
    if (action.type === "SET_STATUS" && action.status === "SOLVED" && !(rule.trigger === "TIME_ELAPSED" && time?.kind === "STATUS_SINCE" && time.status === "PENDING")) {
      issues.push({ path, message: "„Gelöst“ darf eine Regel nur setzen, wenn das Ticket seit einer bestimmten Zeit auf „Wartet auf Kunde“ steht." });
    }
  });
  return issues;
}

function refineRule(rule: z.output<z.ZodObject<typeof ruleFields>>, ctx: z.RefinementCtx) {
  for (const issue of ruleIssues(rule)) ctx.addIssue({ code: "custom", path: issue.path.split("."), message: issue.message });
}

export const ruleSchema = z
  .object({
    ...ruleFields,
    description: ruleFields.description.default(null),
    isActive: ruleFields.isActive.default(false),
    triggerConfig: ruleFields.triggerConfig.default({}),
    conditions: ruleFields.conditions.default({ all: [], any: [] }),
    allowCustomerEmail: ruleFields.allowCustomerEmail.default(false),
    allowAutoSolve: ruleFields.allowAutoSolve.default(false),
  })
  .superRefine(refineRule);
export type RuleInput = z.input<typeof ruleSchema>;
export type RuleData = z.output<typeof ruleSchema>;

/** Teiländerung (z. B. nur ein- oder ausschalten); geprüft wird die zusammengeführte Regel mit `ruleSchema`. */
export const updateRuleSchema = z.object(ruleFields).partial();
export type RulePatch = z.output<typeof updateRuleSchema>;

export const reorderSchema = z.object({ ids: z.array(id).min(1).max(500) });

/** „Testen“: eine (auch ungespeicherte) Regel gegen ein vorhandenes Ticket – ohne etwas zu ändern. */
export const testRuleSchema = z.object({
  /** Ticketnummer oder ID. */
  ticket: z.string().trim().min(1).max(64),
  /** Gespeicherte Regel (für „bereits ausgeführt“ und die Reihum-Zuweisung); fehlt bei einer neuen Regel. */
  ruleId: id.optional(),
  rule: z.object(ruleFields).partial().required({ trigger: true, actions: true }),
});

// ───────────────────────────── Makros ─────────────────────────────

/** Status, die ein Makro setzen darf („Geschlossen“ nur über die Ticketansicht mit Rückfrage). */
export const MACRO_STATUSES = ["OPEN", "PENDING", "WAITING_THIRD_PARTY", "ON_HOLD", "SOLVED"] as const satisfies readonly TicketStatus[];

export const macroActionsSchema = z
  .object({
    /**
     * Text, der als ENTWURF in den Editor kommt (öffentliche Antwort) bzw. als interne Notiz – gesendet wird nichts,
     * der Mitarbeiter schickt die Nachricht selbst ab. Aus einer Antwortvorlage (`templateId`) oder eigenem Text.
     */
    text: z
      .object({ kind: z.enum(["PUBLIC_REPLY", "INTERNAL_NOTE"]), bodyHtml: html.default(""), templateId: id.nullish() })
      .refine((t) => Boolean(t.templateId) || t.bodyHtml.replace(/<[^>]*>/g, "").trim().length > 0, "Bitte einen Text oder eine Vorlage angeben.")
      .nullish(),
    status: z.enum(MACRO_STATUSES).nullish(),
    priority: z.enum(TicketPriority).nullish(),
    /** null: Kategorie entfernen; undefined: unverändert. */
    categoryId: id.nullish(),
    setCategory: z.boolean().default(false),
    addTags: z.array(tagName).max(10).default([]),
    removeTags: z.array(tagName).max(10).default([]),
    /** ME: wer das Makro anwendet; USER: bestimmte Person; NONE: Zuweisung entfernen. */
    assignee: z.object({ mode: z.enum(["ME", "USER", "NONE"]), userId: id.nullish() }).nullish(),
  })
  .refine((a) => a.assignee?.mode !== "USER" || Boolean(a.assignee.userId), { message: "Bitte den Mitarbeiter für die Zuweisung wählen.", path: ["assignee"] })
  .refine((a) => Boolean(a.text || a.status || a.priority || a.setCategory || a.addTags.length || a.removeTags.length || a.assignee), "Das Makro tut nichts – bitte mindestens eine Aktion angeben.");
export type MacroActions = z.output<typeof macroActionsSchema>;

const macroFields = {
  name: z.string().trim().min(2, "Der Name muss mindestens 2 Zeichen haben.").max(80),
  description: z.string().trim().max(300).nullable(),
  /** true: geteiltes Makro für alle (nur Administratoren); false: persönliches Makro. */
  shared: z.boolean(),
  actions: macroActionsSchema,
  isActive: z.boolean(),
  position: z.number().int().min(0).max(100_000),
};
export const macroSchema = z.object({
  ...macroFields,
  description: macroFields.description.default(null),
  shared: macroFields.shared.default(false),
  isActive: macroFields.isActive.default(true),
  position: macroFields.position.default(0),
});
export type MacroInput = z.input<typeof macroSchema>;
export const updateMacroSchema = z.object(macroFields).partial();

export const applyMacroSchema = z.object({ macroId: id });
export const bulkMacroSchema = z.object({ macroId: id, ticketIds: z.array(id).min(1).max(200) });
