import type { AutomationExecutionStatus, AutomationTrigger } from "@/generated/prisma/enums";
import { CHANNEL_LABEL, PRIORITY_LABEL, STATUS_LABEL } from "@/lib/labels";
import type { Condition, DurationUnit, RuleAction, TimeTrigger } from "./schemas";

/**
 * Deutsche Bezeichnungen und lesbare Beschreibungen für Regeln und Makros – für Oberfläche, Test („Testen“) und
 * Ausführungsprotokoll gleichermaßen. Ohne Abhängigkeiten auf Server-Code (auch im Browser verwendbar).
 */

export const TRIGGER_LABEL: Record<AutomationTrigger, string> = {
  TICKET_CREATED: "Ticket erstellt",
  TICKET_UPDATED: "Ticket aktualisiert",
  CUSTOMER_MESSAGE: "Kundennachricht eingegangen",
  TIME_ELAPSED: "Zeit seit … überschritten",
};

export const TRIGGER_HINT: Record<AutomationTrigger, string> = {
  TICKET_CREATED: "Neue Tickets aus allen Kanälen: Arbeitsbereich, E-Mail, Kundenportal, API.",
  TICKET_UPDATED: "Wenn ein Mitarbeiter, der E-Mail-Eingang oder das Kundenportal Felder ändert (Änderungen durch Regeln lösen keine Regeln aus).",
  CUSTOMER_MESSAGE: "Kundennachricht per E-Mail, aus dem Kundenportal oder von Hand erfasst.",
  TIME_ELAPSED: "Der Worker prüft alle 5 Minuten. Je Ticket und Zeitraum höchstens einmal.",
};

export const EXECUTION_STATUS_LABEL: Record<AutomationExecutionStatus, string> = { APPLIED: "Ausgeführt", SKIPPED: "Übersprungen", FAILED: "Fehler" };

/** `many`: Auswahlliste („Werktage“); `dative`: nach „seit“ bzw. „in“ („seit 3 Werktagen“). */
export const UNIT_LABEL: Record<DurationUnit, { one: string; many: string; dative: string }> = {
  MINUTES: { one: "Minute", many: "Minuten", dative: "Minuten" },
  HOURS: { one: "Stunde", many: "Stunden", dative: "Stunden" },
  DAYS: { one: "Tag", many: "Tage", dative: "Tagen" },
  BUSINESS_DAYS: { one: "Werktag", many: "Werktage", dative: "Werktagen" },
};

/** Dauer nach „seit“ bzw. „in“: „seit 1 Tag“, „seit 3 Werktagen“, „in 30 Minuten“. */
export function durationText(amount: number, unit: DurationUnit): string {
  return `${amount} ${amount === 1 ? UNIT_LABEL[unit].one : UNIT_LABEL[unit].dative}`;
}

export const TIME_KIND_LABEL: Record<TimeTrigger["kind"], string> = {
  STATUS_SINCE: "Status seit",
  CUSTOMER_WAITING: "Kunde wartet auf Antwort seit",
  NO_CUSTOMER_REPLY: "Ohne Antwort des Kunden seit",
  NO_ACTIVITY: "Keine Änderung seit",
  SLA_DUE_IN: "SLA-Frist läuft ab in",
  FOLLOW_UP_DUE: "Wiedervorlage fällig",
};

export function describeTimeTrigger(t: TimeTrigger): string {
  switch (t.kind) {
    case "STATUS_SINCE":
      return `Status „${STATUS_LABEL[t.status]}“ seit ${durationText(t.amount, t.unit)}`;
    case "CUSTOMER_WAITING":
      return `Kunde wartet seit ${durationText(t.amount, t.unit)} auf eine Antwort`;
    case "NO_CUSTOMER_REPLY":
      return `Seit ${durationText(t.amount, t.unit)} ohne Antwort des Kunden`;
    case "NO_ACTIVITY":
      return `Seit ${durationText(t.amount, t.unit)} keine Änderung`;
    case "SLA_DUE_IN":
      return `SLA-Frist läuft in ${durationText(t.amount, t.unit)} ab`;
    case "FOLLOW_UP_DUE":
      return "Wiedervorlage fällig";
  }
}

export const CONDITION_FIELD_LABEL: Record<Condition["field"], string> = {
  organization: "Kunde",
  contactEmail: "E-Mail des Ansprechpartners",
  subject: "Betreff",
  text: "Nachrichtentext",
  channel: "Kanal",
  status: "Status",
  priority: "Priorität",
  category: "Kategorie",
  tags: "Tags",
  assignee: "Bearbeiter",
  contract: "Supportvertrag",
  businessHours: "Geschäftszeit",
  vip: "VIP-Kunde",
};

/** Bedienbare Operatoren je Feld (Reihenfolge = Anzeige). */
export const CONDITION_OPS: { [F in Condition["field"]]: { op: Extract<Condition, { field: F }>["op"]; label: string }[] } = {
  organization: [
    { op: "in", label: "ist einer von" },
    { op: "not_in", label: "ist keiner von" },
  ],
  contactEmail: [
    { op: "domain_any", label: "Domain ist eine von" },
    { op: "equals_any", label: "Adresse ist eine von" },
    { op: "missing", label: "fehlt" },
  ],
  subject: [
    { op: "contains_any", label: "enthält eines von" },
    { op: "contains_none", label: "enthält keines von" },
  ],
  text: [
    { op: "contains_any", label: "enthält eines von" },
    { op: "contains_none", label: "enthält keines von" },
  ],
  channel: [
    { op: "in", label: "ist einer von" },
    { op: "not_in", label: "ist keiner von" },
  ],
  status: [
    { op: "in", label: "ist einer von" },
    { op: "not_in", label: "ist keiner von" },
  ],
  priority: [
    { op: "in", label: "ist eine von" },
    { op: "not_in", label: "ist keine von" },
  ],
  category: [
    { op: "in", label: "ist eine von" },
    { op: "not_in", label: "ist keine von" },
  ],
  tags: [
    { op: "has_any", label: "enthält einen von" },
    { op: "has_all", label: "enthält alle" },
    { op: "has_none", label: "enthält keinen von" },
  ],
  assignee: [
    { op: "empty", label: "ist leer" },
    { op: "set", label: "ist gesetzt" },
    { op: "in", label: "ist einer von" },
    { op: "not_in", label: "ist keiner von" },
  ],
  contract: [
    { op: "exists", label: "ist vorhanden" },
    { op: "none", label: "fehlt" },
    { op: "sla_in", label: "mit SLA-Richtlinie" },
  ],
  businessHours: [{ op: "is", label: "ist" }],
  vip: [{ op: "is", label: "ist" }],
};

/** Namen für IDs (Kunden, Kategorien, Benutzer, SLA-Richtlinien, Vorlagen) – fehlt einer, erscheint „(gelöscht)“. */
export type NameLookup = { organizations?: Map<string, string>; categories?: Map<string, string>; users?: Map<string, string>; slaPolicies?: Map<string, string>; templates?: Map<string, string> };

const quoteList = (values: string[]) => values.map((v) => `„${v}“`).join(", ");
const names = (ids: string[], map: Map<string, string> | undefined) => ids.map((v) => map?.get(v) ?? "(gelöscht)");

export function describeCondition(c: Condition, lookup: NameLookup = {}): string {
  const label = CONDITION_FIELD_LABEL[c.field];
  const opLabel = (CONDITION_OPS[c.field] as { op: string; label: string }[]).find((o) => o.op === c.op)?.label ?? c.op;
  switch (c.field) {
    case "organization":
      return `${label} ${opLabel}: ${names(c.values, lookup.organizations).join(", ")}`;
    case "contactEmail":
      return c.op === "missing" ? `${label} fehlt` : `${label}: ${opLabel} ${c.values.join(", ")}`;
    case "subject":
    case "text":
      return `${label} ${opLabel} ${quoteList(c.values)}`;
    case "channel":
      return `${label} ${opLabel}: ${c.values.map((v) => CHANNEL_LABEL[v]).join(", ")}`;
    case "status":
      return `${label} ${opLabel}: ${c.values.map((v) => STATUS_LABEL[v]).join(", ")}`;
    case "priority":
      return `${label} ${opLabel}: ${c.values.map((v) => PRIORITY_LABEL[v]).join(", ")}`;
    case "category":
      return `${label} ${opLabel}: ${c.values.map((v) => (v === "none" ? "ohne Kategorie" : (lookup.categories?.get(v) ?? "(gelöscht)"))).join(", ")}`;
    case "tags":
      return `${label} ${opLabel}: ${c.values.join(", ")}`;
    case "assignee":
      return c.op === "set" || c.op === "empty" ? `${label} ${opLabel}` : `${label} ${opLabel}: ${names(c.values, lookup.users).join(", ")}`;
    case "contract":
      return c.op === "sla_in" ? `${label} ${opLabel}: ${names(c.values, lookup.slaPolicies).join(", ")}` : `${label} ${opLabel}`;
    case "businessHours":
      return c.value ? "Innerhalb der Geschäftszeit" : "Außerhalb der Geschäftszeit";
    case "vip":
      return c.value ? "Kunde ist VIP" : "Kunde ist kein VIP";
  }
}

export const ACTION_LABEL: Record<RuleActionType, string> = {
  SET_PRIORITY: "Priorität setzen",
  SET_CATEGORY: "Kategorie setzen",
  ADD_TAGS: "Tags hinzufügen",
  REMOVE_TAGS: "Tags entfernen",
  ASSIGN: "Bearbeiter zuweisen",
  SET_STATUS: "Status setzen",
  ADD_NOTE: "Interne Notiz hinzufügen",
  NOTIFY: "Mitarbeiter benachrichtigen",
  EMAIL_CUSTOMER: "E-Mail an Kunden (Vorlage)",
};
type RuleActionType = RuleAction["type"];

export const ASSIGN_MODE_LABEL: Record<Extract<RuleAction, { type: "ASSIGN" }>["mode"], string> = {
  USER: "Person",
  ROUND_ROBIN: "Reihum (Round-Robin)",
  LEAST_OPEN: "Gleichmäßig nach offenen Tickets",
  UNASSIGN: "Zuweisung entfernen",
};

export function describeAction(a: RuleAction, lookup: NameLookup = {}): string {
  switch (a.type) {
    case "SET_PRIORITY":
      return `Priorität „${PRIORITY_LABEL[a.priority]}“`;
    case "SET_CATEGORY":
      return a.categoryId ? `Kategorie „${lookup.categories?.get(a.categoryId) ?? "(gelöscht)"}“` : "Kategorie entfernen";
    case "ADD_TAGS":
      return `Tags hinzufügen: ${a.tags.join(", ")}`;
    case "REMOVE_TAGS":
      return `Tags entfernen: ${a.tags.join(", ")}`;
    case "ASSIGN": {
      const pool = a.pool.length ? ` (unter ${names(a.pool, lookup.users).join(", ")})` : "";
      if (a.mode === "USER") return `Zuweisen an ${lookup.users?.get(a.userId ?? "") ?? "(gelöscht)"}`;
      if (a.mode === "UNASSIGN") return "Zuweisung entfernen";
      return `Zuweisen: ${ASSIGN_MODE_LABEL[a.mode]}${pool}`;
    }
    case "SET_STATUS":
      return `Status „${STATUS_LABEL[a.status]}“`;
    case "ADD_NOTE":
      return "Interne Notiz hinzufügen";
    case "NOTIFY":
      return a.recipients === "ASSIGNEE" ? "Bearbeiter benachrichtigen" : `Benachrichtigen: ${names(a.userIds, lookup.users).join(", ")}`;
    case "EMAIL_CUSTOMER":
      return `E-Mail an den Ansprechpartner: Vorlage „${lookup.templates?.get(a.templateId) ?? "(gelöscht)"}“`;
  }
}

/** Platzhalter in Notizen, Benachrichtigungen, Makro-Texten und Erinnerungen. */
export const AUTOMATION_PLACEHOLDERS = ["{{ticket.number}}", "{{ticket.subject}}", "{{contact.name}}", "{{agent.name}}"] as const;
