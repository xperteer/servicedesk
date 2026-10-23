import { DateTime } from "luxon";
import type { TicketChannel, TicketPriority, TicketStatus } from "@/generated/prisma/enums";
import { isBusinessDay, type BusinessHours } from "@/modules/tickets/sla";
import type { Condition, Conditions, DurationUnit, TimeTrigger } from "./schemas";

/**
 * Reine Auswertung von Regeln (ohne Datenbank, ohne Uhr): Bedingungen und zeitbasierte Auslöser. Die Funktionen
 * erhalten einen Schnappschuss des Tickets und den Zeitpunkt „jetzt“ – so sind sie vollständig testbar
 * (src/modules/automation/automation.test.ts) und liefern für „Testen“ dieselben Ergebnisse wie die Ausführung.
 */

/** Schnappschuss eines Tickets für die Auswertung (geladen von `loadRuleTicket` in engine.ts). */
export type RuleTicket = {
  id: string;
  number: number;
  subject: string;
  description: string;
  status: TicketStatus;
  priority: TicketPriority;
  channel: TicketChannel;
  organizationId: string;
  organizationName: string;
  isVip: boolean;
  contact: { id: string; name: string; email: string | null; isActive: boolean } | null;
  categoryId: string | null;
  tags: string[];
  assigneeId: string | null;
  assigneeName: string | null;
  contract: { id: string; slaPolicyId: string | null } | null;
  /** Geschäftszeiten der SLA-Richtlinie des Tickets (sonst Standard-Richtlinie, sonst Mo–Fr 8–17 Uhr Berlin). */
  businessHours: BusinessHours;
  statusChangedAt: Date;
  lastCustomerMessageAt: Date | null;
  lastAgentReplyAt: Date | null;
  updatedAt: Date;
  createdAt: Date;
  followUpAt: Date | null;
  firstResponseDueAt: Date | null;
  firstRespondedAt: Date | null;
  resolutionDueAt: Date | null;
  slaPausedAt: Date | null;
  deletedAt: Date | null;
  mergedIntoId: string | null;
};

export const FALLBACK_BUSINESS_HOURS: BusinessHours = { timezone: "Europe/Berlin", workdays: [1, 2, 3, 4, 5], dayStartMinutes: 480, dayEndMinutes: 1020 };

export type EvaluationInput = {
  ticket: RuleTicket;
  /** Text, auf den „Nachrichtentext“ prüft: die auslösende Kundennachricht bzw. die Anfrage. */
  text: string;
  now: Date;
};

/** Kleinschreibung und einheitliche Leerzeichen – „System  steht“ findet „system steht“. */
export function normalizeText(text: string): string {
  return text.toLocaleLowerCase("de-DE").replace(/\s+/g, " ").trim();
}

/** Enthält der Text mindestens einen der Begriffe (ohne Rücksicht auf Groß- und Kleinschreibung)? */
export function containsAny(text: string, phrases: readonly string[]): boolean {
  const haystack = normalizeText(text);
  return phrases.some((p) => {
    const needle = normalizeText(p);
    return needle.length > 0 && haystack.includes(needle);
  });
}

function domainOf(address: string): string {
  return address.slice(address.lastIndexOf("@") + 1).toLowerCase();
}

/** Domain-Vergleich: genau diese Domain oder eine Subdomain davon („@“ am Anfang ist erlaubt). */
export function domainMatches(address: string, domains: readonly string[]): boolean {
  const domain = domainOf(address);
  return domains.some((d) => {
    const want = d.replace(/^@/, "").toLowerCase();
    return want.length > 0 && (domain === want || domain.endsWith(`.${want}`));
  });
}

/** Liegt `now` innerhalb der Geschäftszeit (Wochentag und Uhrzeit in der Zeitzone der Richtlinie)? */
export function isWithinBusinessHours(now: Date, bh: BusinessHours): boolean {
  const local = DateTime.fromJSDate(now, { zone: bh.timezone });
  if (!isBusinessDay(local, bh)) return false;
  const minutes = local.hour * 60 + local.minute;
  return minutes >= bh.dayStartMinutes && minutes < bh.dayEndMinutes;
}

export function evaluateCondition(c: Condition, input: EvaluationInput): boolean {
  const t = input.ticket;
  const inList = <T>(value: T, values: readonly T[], op: "in" | "not_in") => (op === "in" ? values.includes(value) : !values.includes(value));
  switch (c.field) {
    case "organization":
      return inList(t.organizationId, c.values, c.op);
    case "contactEmail": {
      const email = t.contact?.email?.toLowerCase() ?? null;
      if (c.op === "missing") return !email;
      if (!email) return false;
      return c.op === "equals_any" ? c.values.includes(email) : domainMatches(email, c.values);
    }
    case "subject":
      return c.op === "contains_any" ? containsAny(t.subject, c.values) : !containsAny(t.subject, c.values);
    case "text":
      return c.op === "contains_any" ? containsAny(input.text, c.values) : !containsAny(input.text, c.values);
    case "channel":
      return inList(t.channel, c.values, c.op);
    case "status":
      return inList(t.status, c.values, c.op);
    case "priority":
      return inList(t.priority, c.values, c.op);
    case "category":
      return inList(t.categoryId ?? "none", c.values, c.op);
    case "tags": {
      const tags = new Set(t.tags);
      if (c.op === "has_any") return c.values.some((v) => tags.has(v));
      if (c.op === "has_all") return c.values.every((v) => tags.has(v));
      return !c.values.some((v) => tags.has(v));
    }
    case "assignee":
      if (c.op === "set") return t.assigneeId !== null;
      if (c.op === "empty") return t.assigneeId === null;
      // „ist keiner von“ trifft auch auf Tickets ohne Bearbeiter zu.
      return c.op === "in" ? t.assigneeId !== null && c.values.includes(t.assigneeId) : t.assigneeId === null || !c.values.includes(t.assigneeId);
    case "contract":
      if (c.op === "exists") return t.contract !== null;
      if (c.op === "none") return t.contract === null;
      return t.contract !== null && t.contract.slaPolicyId !== null && c.values.includes(t.contract.slaPolicyId);
    case "businessHours":
      return isWithinBusinessHours(input.now, t.businessHours) === c.value;
    case "vip":
      return t.isVip === c.value;
  }
}

export type ConditionResult = { group: "all" | "any"; index: number; condition: Condition; matched: boolean };

/** Alle Bedingungen aus „alle“ und mindestens eine aus „mindestens eine“ (falls vorhanden). */
export function evaluateConditions(conditions: Conditions, input: EvaluationInput): { matched: boolean; results: ConditionResult[] } {
  const results: ConditionResult[] = [
    ...conditions.all.map((condition, index) => ({ group: "all" as const, index, condition, matched: evaluateCondition(condition, input) })),
    ...conditions.any.map((condition, index) => ({ group: "any" as const, index, condition, matched: evaluateCondition(condition, input) })),
  ];
  const allOk = results.filter((r) => r.group === "all").every((r) => r.matched);
  const anyResults = results.filter((r) => r.group === "any");
  const anyOk = anyResults.length === 0 || anyResults.some((r) => r.matched);
  return { matched: allOk && anyOk, results };
}

// ───────────────────────────── Zeit ─────────────────────────────

/**
 * Addiert Werktage (Arbeitstage der Richtlinie ohne Feiertage, in ihrer Zeitzone) – das Ergebnis hat dieselbe Uhrzeit wie der
 * Ausgangspunkt. Beispiel: Freitag 15:00 + 3 Werktage (Mo–Fr) = Mittwoch 15:00.
 */
export function addWorkdays(start: Date, days: number, bh: BusinessHours): Date {
  if (bh.workdays.length === 0) throw new Error("Ungültige Geschäftszeiten: kein Arbeitstag.");
  let t = DateTime.fromJSDate(start, { zone: bh.timezone });
  let counted = 0;
  for (let guard = 0; counted < days && guard < days * 7 + 60; guard++) {
    t = t.plus({ days: 1 });
    if (isBusinessDay(t, bh)) counted++;
  }
  return t.toJSDate();
}

export function addDuration(start: Date, amount: number, unit: DurationUnit, bh: BusinessHours): Date {
  switch (unit) {
    case "MINUTES":
      return new Date(start.getTime() + amount * 60_000);
    case "HOURS":
      return new Date(start.getTime() + amount * 3_600_000);
    case "DAYS":
      // Kalendertage in der Zeitzone der Richtlinie (sommerzeitfest: gleiche Uhrzeit).
      return DateTime.fromJSDate(start, { zone: bh.timezone }).plus({ days: amount }).toJSDate();
    case "BUSINESS_DAYS":
      return addWorkdays(start, amount, bh);
  }
}

/** Mindestdauer in Millisekunden (für die Vorauswahl in der Datenbank – Werktage sind mindestens Kalendertage). */
export function minimumDurationMs(amount: number, unit: DurationUnit): number {
  switch (unit) {
    case "MINUTES":
      return amount * 60_000;
    case "HOURS":
      return amount * 3_600_000;
    case "DAYS":
    case "BUSINESS_DAYS":
      // Eine Stunde Spielraum für die Sommerzeitumstellung.
      return amount * 86_400_000 - 3_600_000;
  }
}

const ACTIVE: readonly TicketStatus[] = ["NEW", "OPEN", "PENDING", "WAITING_THIRD_PARTY", "ON_HOLD"];

export type TimeState = {
  /** Bezugspunkt des Zeitraums (z. B. letzter Statuswechsel) – null: Auslöser trifft gar nicht zu. */
  anchor: Date | null;
  /** Ab wann der Auslöser greift. */
  dueAt: Date | null;
  due: boolean;
  /** Kennung des Zeitraums: Je Regel, Ticket und Zeitraum wird höchstens einmal ausgeführt. */
  periodKey: string | null;
};

const NONE: TimeState = { anchor: null, dueAt: null, due: false, periodKey: null };

/** Wann greift ein zeitbasierter Auslöser für dieses Ticket – und für welchen Zeitraum? */
export function timeTriggerState(trigger: TimeTrigger, t: RuleTicket, now: Date): TimeState {
  if (t.deletedAt || t.mergedIntoId || t.status === "CLOSED") return NONE;
  const state = (anchor: Date | null, dueAt: Date | null, key: string | null): TimeState =>
    anchor && dueAt ? { anchor, dueAt, due: now.getTime() >= dueAt.getTime(), periodKey: key ?? anchor.toISOString() } : NONE;
  switch (trigger.kind) {
    case "STATUS_SINCE": {
      if (t.status !== trigger.status) return NONE;
      return state(t.statusChangedAt, addDuration(t.statusChangedAt, trigger.amount, trigger.unit, t.businessHours), `status:${t.status}:${t.statusChangedAt.toISOString()}`);
    }
    case "CUSTOMER_WAITING": {
      const anchor = t.lastCustomerMessageAt;
      if (!anchor || !ACTIVE.includes(t.status) || (t.lastAgentReplyAt && t.lastAgentReplyAt >= anchor)) return NONE;
      return state(anchor, addDuration(anchor, trigger.amount, trigger.unit, t.businessHours), `customer:${anchor.toISOString()}`);
    }
    case "NO_CUSTOMER_REPLY": {
      const anchor = t.lastAgentReplyAt;
      if (!anchor || !ACTIVE.includes(t.status) || (t.lastCustomerMessageAt && t.lastCustomerMessageAt >= anchor)) return NONE;
      return state(anchor, addDuration(anchor, trigger.amount, trigger.unit, t.businessHours), `agent:${anchor.toISOString()}`);
    }
    case "NO_ACTIVITY": {
      if (!ACTIVE.includes(t.status)) return NONE;
      return state(t.updatedAt, addDuration(t.updatedAt, trigger.amount, trigger.unit, t.businessHours), `activity:${t.updatedAt.toISOString()}`);
    }
    case "SLA_DUE_IN": {
      if (!ACTIVE.includes(t.status)) return NONE;
      const candidates: { kind: string; due: Date }[] = [];
      if (t.firstResponseDueAt && !t.firstRespondedAt) candidates.push({ kind: "firstResponse", due: t.firstResponseDueAt });
      if (t.resolutionDueAt && !t.slaPausedAt) candidates.push({ kind: "resolution", due: t.resolutionDueAt });
      const next = candidates.sort((a, b) => a.due.getTime() - b.due.getTime())[0];
      if (!next) return NONE;
      const ms = trigger.unit === "HOURS" ? trigger.amount * 3_600_000 : trigger.amount * 60_000;
      return state(next.due, new Date(next.due.getTime() - ms), `sla:${next.kind}:${next.due.toISOString()}`);
    }
    case "FOLLOW_UP_DUE": {
      if (!t.followUpAt || !ACTIVE.includes(t.status)) return NONE;
      return state(t.followUpAt, t.followUpAt, `followup:${t.followUpAt.toISOString()}`);
    }
  }
}
