import { randomUUID } from "node:crypto";
import type { AutomationRule, Prisma } from "@/generated/prisma/client";
import type { AutomationTrigger } from "@/generated/prisma/enums";
import { ruleCtx } from "@/lib/context";
import { inTransaction, prisma, withAdvisoryLock, type Db } from "@/lib/db";
import { ACTIVE_STATUSES } from "@/lib/labels";
import type { Lang } from "@/lib/language";
import { logger } from "@/lib/logger";
import { audit } from "@/modules/audit/audit";
import { ticketReference } from "@/modules/mail/acknowledgement";
import { contactLanguage } from "@/modules/mail/language";
import { findConfiguredMailbox, mailConfig } from "@/modules/mail/mailbox";
import { queueRuleMail, ruleMailRecipient } from "@/modules/mail/rule-mail";
import { templateBodyFor } from "@/modules/mail/templates";
import { notify } from "@/modules/notifications/service";
import { addRuleComment, systemUpdateTicket } from "@/modules/tickets/service";
import { loadHolidayCalendar, withHolidays } from "@/modules/tickets/holiday-service";
import type { BusinessHours } from "@/modules/tickets/sla";
import { evaluateConditions, FALLBACK_BUSINESS_HOURS, minimumDurationMs, timeTriggerState, type RuleTicket, type TimeState } from "./evaluate";
import { planFieldChanges, pickLeastOpen, pickRoundRobin, renderPlaceholdersHtml, renderPlaceholdersText, type AssigneeChoice, type FieldPatch, type PlaceholderValues, type PlannedStep } from "./plan";
import { conditionsSchema, ruleActionSchema, ruleIssues, triggerConfigSchema, type Conditions, type RuleAction, type TimeTrigger, type TriggerConfig } from "./schemas";

/**
 * Regel-Engine (docs/AUTOMATIONEN.md): wertet Regeln zu Ereignissen der Outbox und im Zeitjob aus und führt ihre
 * Aktionen über die vorhandenen Service-Funktionen aus – mit dem Kontext SYSTEM und der Regel als Urheber
 * (`ruleCtx`), also protokolliert „durch Regel „…““ und im Verlauf sichtbar.
 *
 * Schutz vor Schleifen und Ketten:
 *  - Änderungen einer Regel erzeugen Ereignisse mit `causedByRuleId`; solche Ereignisse lösen keine Regeln aus
 *    (höchstens eine Stufe).
 *  - Jede Ausführung hat einen eindeutigen Schlüssel (`dedupeKey`): je Ereignis bzw. je Zeitraum und Regel höchstens
 *    einmal – auch wenn ein Ereignis erneut verarbeitet wird oder zwei Worker laufen.
 *  - Je Ticket höchstens `MAX_EXECUTIONS_PER_TICKET_PER_HOUR` ausgeführte Regeln pro Stunde.
 */

export const MAX_EXECUTIONS_PER_TICKET_PER_HOUR = 20;
/** Höchstzahl der Tickets, die der Zeitjob je Regel und Lauf prüft (die übrigen folgen im nächsten Lauf). */
export const TIME_RULE_BATCH = 300;

export type ParsedRule = {
  id: string;
  name: string;
  trigger: AutomationTrigger;
  triggerConfig: TriggerConfig;
  conditions: Conditions;
  actions: RuleAction[];
  allowCustomerEmail: boolean;
  allowAutoSolve: boolean;
  roundRobinLastUserId: string | null;
};

/** Prüft eine gespeicherte Regel erneut (Schema und fachliche Regeln) – ungültige Regeln werden nie ausgeführt. */
export function parseRule(row: Pick<AutomationRule, "id" | "name" | "trigger" | "triggerConfig" | "conditions" | "actions" | "allowCustomerEmail" | "allowAutoSolve" | "roundRobinLastUserId">): ParsedRule | { invalid: string } {
  const triggerConfig = triggerConfigSchema.safeParse(row.triggerConfig);
  const conditions = conditionsSchema.safeParse(row.conditions);
  const actions = ruleActionSchema.array().min(1).safeParse(row.actions);
  if (!triggerConfig.success || !conditions.success || !actions.success) return { invalid: "Die gespeicherte Regel ist ungültig (Bedingungen oder Aktionen)." };
  const issues = ruleIssues({ trigger: row.trigger, triggerConfig: triggerConfig.data, actions: actions.data });
  if (issues.length) return { invalid: issues[0]!.message };
  return {
    id: row.id,
    name: row.name,
    trigger: row.trigger,
    triggerConfig: triggerConfig.data,
    conditions: conditions.data,
    actions: actions.data,
    allowCustomerEmail: row.allowCustomerEmail,
    allowAutoSolve: row.allowAutoSolve,
    roundRobinLastUserId: row.roundRobinLastUserId,
  };
}

// ───────────────────────────── Schnappschuss ─────────────────────────────

const snapshotInclude = {
  organization: { select: { name: true, isVip: true } },
  contact: { select: { id: true, firstName: true, lastName: true, email: true, isActive: true } },
  assignee: { select: { id: true, name: true } },
  tags: { select: { tag: { select: { name: true } } } },
  contract: { select: { id: true, slaPolicyId: true } },
  slaPolicy: { select: { timezone: true, workdays: true, dayStartMinutes: true, dayEndMinutes: true, observeHolidays: true } },
} satisfies Prisma.TicketInclude;

/** Lädt den Schnappschuss eines Tickets für die Auswertung (ohne Prüfung des Kundenumfangs – der Aufrufer prüft). */
export async function loadRuleTicket(db: Db, ticketId: string): Promise<RuleTicket | null> {
  const t = await db.ticket.findUnique({ where: { id: ticketId }, include: snapshotInclude });
  if (!t) return null;
  const policy = t.slaPolicy ?? (await db.slaPolicy.findFirst({ where: { isDefault: true }, select: { timezone: true, workdays: true, dayStartMinutes: true, dayEndMinutes: true, observeHolidays: true } }));
  // Werktage und Geschäftszeit ohne Feiertage (Verwaltung → SLA → Feiertage), wie bei den SLA-Fristen.
  const base: BusinessHours & { observeHolidays?: boolean } = policy && policy.workdays.length > 0 && policy.dayEndMinutes > policy.dayStartMinutes ? policy : FALLBACK_BUSINESS_HOURS;
  const businessHours = withHolidays(base, await loadHolidayCalendar(db));
  return {
    id: t.id,
    number: t.number,
    subject: t.subject,
    description: t.description,
    status: t.status,
    priority: t.priority,
    channel: t.channel,
    organizationId: t.organizationId,
    organizationName: t.organization.name,
    isVip: t.organization.isVip,
    contact: t.contact ? { id: t.contact.id, name: [t.contact.firstName, t.contact.lastName].filter(Boolean).join(" "), email: t.contact.email, isActive: t.contact.isActive } : null,
    categoryId: t.categoryId,
    tags: t.tags.map((x) => x.tag.name).sort(),
    assigneeId: t.assigneeId,
    assigneeName: t.assignee?.name ?? null,
    contract: t.contract,
    businessHours,
    statusChangedAt: t.statusChangedAt,
    lastCustomerMessageAt: t.lastCustomerMessageAt,
    lastAgentReplyAt: t.lastAgentReplyAt,
    updatedAt: t.updatedAt,
    createdAt: t.createdAt,
    followUpAt: t.followUpAt,
    firstResponseDueAt: t.firstResponseDueAt,
    firstRespondedAt: t.firstRespondedAt,
    resolutionDueAt: t.resolutionDueAt,
    slaPausedAt: t.slaPausedAt,
    deletedAt: t.deletedAt,
    mergedIntoId: t.mergedIntoId,
  };
}

/** Regeln wirken nur auf Tickets, die nicht im Papierkorb, nicht zusammengeführt und nicht geschlossen sind. */
export function ruleEligible(t: RuleTicket): boolean {
  return !t.deletedAt && !t.mergedIntoId && t.status !== "CLOSED";
}

// ───────────────────────────── Planung ─────────────────────────────

/** Aktive Mitarbeiter mit Zugriff auf den Kunden – Kandidaten für Zuweisungen, stabil nach Name sortiert. */
export async function assignableUsers(db: Db, organizationId: string): Promise<{ id: string; name: string; email: string }[]> {
  return db.user.findMany({
    where: { isActive: true, OR: [{ role: "ADMIN" }, { restrictedToOrganizations: false }, { organizationAccess: { some: { organizationId } } }] },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: { id: true, name: true, email: true },
  });
}

async function chooseAssignee(db: Db, action: Extract<RuleAction, { type: "ASSIGN" }>, ticket: RuleTicket, rule: Pick<ParsedRule, "roundRobinLastUserId">): Promise<AssigneeChoice & { cursor?: string }> {
  if (action.mode === "UNASSIGN") return { userId: null, name: null };
  const users = await assignableUsers(db, ticket.organizationId);
  if (action.mode === "USER") {
    const user = users.find((u) => u.id === action.userId);
    return user ? { userId: user.id, name: user.name } : { unavailable: "Der gewählte Mitarbeiter ist deaktiviert oder hat keinen Zugriff auf diesen Kunden" };
  }
  const pool = action.pool.length ? users.filter((u) => action.pool.includes(u.id)) : users;
  if (pool.length === 0) return { unavailable: "Kein aktiver Mitarbeiter mit Zugriff auf diesen Kunden" };
  const ids = pool.map((u) => u.id);
  let chosen: string | null;
  if (action.mode === "ROUND_ROBIN") {
    chosen = pickRoundRobin(ids, rule.roundRobinLastUserId);
  } else {
    const counts = await db.ticket.groupBy({ by: ["assigneeId"], where: { assigneeId: { in: ids }, status: { in: ACTIVE_STATUSES }, deletedAt: null, mergedIntoId: null }, _count: { _all: true } });
    chosen = pickLeastOpen(ids, new Map(counts.map((c) => [c.assigneeId!, c._count._all])), rule.roundRobinLastUserId);
  }
  const user = pool.find((u) => u.id === chosen)!;
  return { userId: user.id, name: user.name, cursor: user.id };
}

export type RulePlan = {
  steps: PlannedStep[];
  patch: FieldPatch;
  note: string | null;
  notify: { userIds: string[]; title: string; body: string | null } | null;
  email: { bodyHtml: string; language: Lang } | null;
  roundRobinUserId: string | null;
};

function placeholderValues(ticket: RuleTicket, agentName: string | null): PlaceholderValues {
  return { ticketReference: ticketReference(ticket.number), ticketSubject: ticket.subject, contactName: ticket.contact?.name || null, agentName };
}

/** Bezugspunkt für „Kunde hat inzwischen geantwortet“ bei Erinnerungen. */
function emailReference(trigger: TimeTrigger | undefined, ticket: RuleTicket, timeState: TimeState | null): Date {
  if (timeState?.anchor && trigger && (trigger.kind === "STATUS_SINCE" || trigger.kind === "NO_CUSTOMER_REPLY" || trigger.kind === "NO_ACTIVITY")) return timeState.anchor;
  return ticket.statusChangedAt;
}

/**
 * Plant alle Aktionen einer Regel für ein Ticket – nur lesend. „Testen“ zeigt das Ergebnis an; die Ausführung
 * plant in ihrer Transaktion erneut und setzt den Plan dann um.
 */
export async function planRule(db: Db, rule: ParsedRule, ticket: RuleTicket, options: { now: Date; timeState: TimeState | null }): Promise<RulePlan> {
  const assignAction = rule.actions.find((a): a is Extract<RuleAction, { type: "ASSIGN" }> => a.type === "ASSIGN");
  const assignee = assignAction ? await chooseAssignee(db, assignAction, ticket, rule) : undefined;
  const categoryIds = rule.actions.flatMap((a) => (a.type === "SET_CATEGORY" && a.categoryId ? [a.categoryId] : []));
  const categories = categoryIds.length ? await db.category.findMany({ where: { id: { in: categoryIds } }, select: { id: true, name: true } }) : [];
  const fields = planFieldChanges(rule.actions, ticket, { assignee, allowAutoSolve: rule.allowAutoSolve, categoryName: (id) => categories.find((c) => c.id === id)?.name ?? null });
  const fieldSteps = [...fields.steps];

  const plan: RulePlan = { steps: [], patch: fields.patch, note: null, notify: null, email: null, roundRobinUserId: assignee && "cursor" in assignee && fields.patch.assigneeId ? (assignee.cursor ?? null) : null };
  const finalAssigneeId = fields.patch.assigneeId !== undefined ? fields.patch.assigneeId : ticket.assigneeId;
  const finalAssigneeName = assignee && "userId" in assignee && fields.patch.assigneeId !== undefined ? assignee.name : ticket.assigneeName;
  const values = placeholderValues(ticket, finalAssigneeName);

  for (const action of rule.actions) {
    switch (action.type) {
      case "ADD_NOTE":
        plan.note = renderPlaceholdersHtml(action.bodyHtml, values);
        plan.steps.push({ type: action.type, outcome: "apply", detail: "Interne Notiz" });
        break;
      case "NOTIFY": {
        const allowed = new Set((await assignableUsers(db, ticket.organizationId)).map((u) => u.id));
        let userIds: string[];
        if (action.recipients === "USERS") userIds = action.userIds.filter((id) => allowed.has(id));
        else if (finalAssigneeId && allowed.has(finalAssigneeId)) userIds = [finalAssigneeId];
        // Ohne (zugreifenden) Bearbeiter: alle aktiven Administratoren – wie bei Wiedervorlagen und SLA-Meldungen.
        else userIds = (await db.user.findMany({ where: { role: "ADMIN", isActive: true }, select: { id: true } })).map((u) => u.id);
        if (userIds.length === 0) {
          plan.steps.push({ type: action.type, outcome: "skip", detail: "Kein aktiver Empfänger mit Zugriff auf den Kunden" });
          break;
        }
        const message = renderPlaceholdersText(action.message, values).trim();
        plan.notify = { userIds, title: (message || `Regel „${rule.name}“`).slice(0, 200), body: message ? `Regel „${rule.name}“` : null };
        plan.steps.push({ type: action.type, outcome: "apply", detail: `${userIds.length === 1 ? "1 Mitarbeiter" : `${userIds.length} Mitarbeiter`} benachrichtigt` });
        break;
      }
      case "EMAIL_CUSTOMER": {
        const skip = (detail: string) => plan.steps.push({ type: action.type, outcome: "skip", detail });
        if (!rule.allowCustomerEmail) {
          skip("E-Mails an Kunden sind für diese Regel nicht freigegeben");
          break;
        }
        if (rule.trigger !== "TIME_ELAPSED") {
          skip("E-Mails an Kunden nur bei zeitbasierten Regeln");
          break;
        }
        const template = await db.replyTemplate.findUnique({ where: { id: action.templateId }, select: { bodyHtml: true, bodyHtmlEn: true, isActive: true, name: true } });
        if (!template || !template.isActive) {
          skip("Die Antwortvorlage gibt es nicht mehr oder sie ist inaktiv");
          break;
        }
        // Erinnerungen nur, wenn das Team zuletzt geschrieben hat und der Kunde seitdem nicht geantwortet hat.
        const lastCustomer = ticket.lastCustomerMessageAt;
        if (lastCustomer && (!ticket.lastAgentReplyAt || lastCustomer > ticket.lastAgentReplyAt)) {
          skip("Der Kunde hat zuletzt geschrieben – keine Erinnerung");
          break;
        }
        const reference = emailReference(rule.triggerConfig.time, ticket, options.timeState);
        if (lastCustomer && lastCustomer > reference) {
          skip("Der Kunde hat inzwischen geantwortet");
          break;
        }
        const alreadySent = await db.comment.count({ where: { ticketId: ticket.id, ruleId: rule.id, visibility: "PUBLIC", createdAt: { gte: reference } } });
        if (alreadySent > 0) {
          skip("Für diesen Zeitraum wurde bereits eine Erinnerung gesendet");
          break;
        }
        const config = mailConfig();
        const mailbox = config ? await findConfiguredMailbox(db) : null;
        if (!config) {
          skip("Die E-Mail-Anbindung ist nicht eingerichtet");
          break;
        }
        if (mailbox && !mailbox.isActive) {
          skip("Die E-Mail-Anbindung ist pausiert");
          break;
        }
        const to = ruleMailRecipient(ticket.contact, config.mailbox);
        if (typeof to !== "string") {
          skip(to.reason);
          break;
        }
        // Fassung in der Sprache des Ansprechpartners (Englisch nur, wenn die Vorlage eine englische Fassung hat).
        const variant = templateBodyFor(template, await contactLanguage(db, ticket.contact?.id, ticket.organizationId));
        plan.email = { bodyHtml: renderPlaceholdersHtml(variant.html, values), language: variant.language };
        plan.steps.push({ type: action.type, outcome: "apply", detail: `E-Mail an ${to} (Vorlage „${template.name}“${variant.language === "EN" ? ", englisch" : ""})` });
        break;
      }
      default:
        plan.steps.push(fieldSteps.shift()!);
    }
  }
  return plan;
}

// ───────────────────────────── Ausführung ─────────────────────────────

export type ExecutionOutcome = "applied" | "skipped" | "failed" | "duplicate" | "nomatch" | "ineligible" | "limited";

type ExecuteOptions = {
  trigger: AutomationTrigger;
  /** Einmal-Schlüssel der Ausführung (Ereignis bzw. Zeitraum). */
  dedupeKey: string;
  now: Date;
  /** Text für „Nachrichtentext“: auslösende Kundennachricht, sonst die Anfrage. */
  text?: string;
  timeState?: TimeState | null;
};

function stepsJson(steps: PlannedStep[]): Prisma.InputJsonValue {
  return steps.map((s) => ({ type: s.type, outcome: s.outcome, detail: s.detail }));
}

/**
 * Wertet eine Regel für ein Ticket aus und führt sie ggf. aus – alle Änderungen in EINER Transaktion zusammen mit dem
 * Protokolleintrag. Ein Fehler rollt alles zurück und wird als „Fehler“ protokolliert (ohne erneuten Versuch).
 */
export async function executeRule(rule: ParsedRule, ticketId: string, options: ExecuteOptions): Promise<ExecutionOutcome> {
  const { now } = options;
  const snapshot = await loadRuleTicket(prisma, ticketId);
  if (!snapshot || !ruleEligible(snapshot)) return "ineligible";
  const evaluation = evaluateConditions(rule.conditions, { ticket: snapshot, text: options.text ?? snapshot.description, now });
  if (!evaluation.matched) return "nomatch";
  if (await prisma.automationRuleExecution.findUnique({ where: { dedupeKey: options.dedupeKey }, select: { id: true } })) return "duplicate";

  const base = { ruleId: rule.id, ticketId, ticketNumber: snapshot.number, organizationId: snapshot.organizationId, trigger: options.trigger };
  const recent = await prisma.automationRuleExecution.count({ where: { ticketId, status: "APPLIED", at: { gte: new Date(now.getTime() - 3_600_000) } } });
  if (recent >= MAX_EXECUTIONS_PER_TICKET_PER_HOUR) {
    // Zeitbasierte Regeln versuchen es im nächsten Lauf erneut; ein Ereignis wird als übersprungen festgehalten.
    if (options.trigger === "TIME_ELAPSED") return "limited";
    await prisma.automationRuleExecution.createMany({
      data: [{ id: randomUUID(), ...base, dedupeKey: options.dedupeKey, status: "SKIPPED", summary: [{ type: "LIMIT", outcome: "skip", detail: `Obergrenze erreicht: höchstens ${MAX_EXECUTIONS_PER_TICKET_PER_HOUR} Regelausführungen je Ticket und Stunde` }], at: now }],
      skipDuplicates: true,
    });
    return "limited";
  }

  const ctx = ruleCtx(rule);
  const auditMetadata = { source: "rule", ruleId: rule.id, ruleName: rule.name };
  try {
    return await inTransaction(prisma, async (tx) => {
      const executionId = randomUUID();
      // Zuerst den Einmal-Schlüssel belegen: Läuft dieselbe Ausführung gleichzeitig, gewinnt genau eine.
      const claimed = await tx.automationRuleExecution.createMany({ data: [{ id: executionId, ...base, dedupeKey: options.dedupeKey, status: "SKIPPED", summary: [], at: now }], skipDuplicates: true });
      if (claimed.count === 0) return "duplicate" as const;
      const ticket = await loadRuleTicket(tx, ticketId);
      if (!ticket || !ruleEligible(ticket)) throw new Error("Das Ticket ist inzwischen geschlossen, gelöscht oder zusammengeführt.");
      const plan = await planRule(tx, rule, ticket, { now, timeState: options.timeState ?? null });

      if (Object.keys(plan.patch).length) await systemUpdateTicket(ctx, ticketId, plan.patch, now, { db: tx, auditMetadata });
      if (plan.note) await addRuleComment(tx, ctx, ticket, { visibility: "INTERNAL", bodyHtml: plan.note, rule, now });
      if (plan.notify) {
        for (const userId of plan.notify.userIds) {
          await notify(tx, { userId, type: "RULE_NOTIFICATION", title: plan.notify.title, body: plan.notify.body, ticketId, dedupeKey: `rule:${executionId}:${userId}` });
        }
        await audit(tx, ctx, { action: "rule.notify", entityType: "ticket", entityId: ticketId, organizationId: ticket.organizationId, ticketId, metadata: { ...auditMetadata, recipients: plan.notify.userIds.length } });
      }
      if (plan.email) {
        // Signatur mit dem Bearbeiter – auch einem, den diese Regel eben zugewiesen hat.
        const agentId = plan.patch.assigneeId !== undefined ? plan.patch.assigneeId : ticket.assigneeId;
        const assignee = agentId ? await tx.user.findUnique({ where: { id: agentId }, select: { name: true, email: true, isActive: true } }) : null;
        const result = await queueRuleMail(tx, ctx, {
          rule,
          ticket: { id: ticket.id, number: ticket.number, subject: ticket.subject, organizationId: ticket.organizationId, contactId: ticket.contact?.id ?? null },
          contact: ticket.contact,
          bodyHtml: plan.email.bodyHtml,
          language: plan.email.language,
          agent: assignee?.isActive ? { name: assignee.name, email: assignee.email } : null,
          now,
        });
        if (!result.queued) {
          const step = plan.steps.find((s) => s.type === "EMAIL_CUSTOMER");
          if (step) Object.assign(step, { outcome: "skip", detail: result.reason });
        }
      }
      if (plan.roundRobinUserId) await tx.automationRule.update({ where: { id: rule.id }, data: { roundRobinLastUserId: plan.roundRobinUserId } });

      const applied = plan.steps.some((s) => s.outcome === "apply");
      await tx.automationRuleExecution.update({ where: { id: executionId }, data: { status: applied ? "APPLIED" : "SKIPPED", summary: stepsJson(plan.steps) } });
      await tx.automationRule.update({ where: { id: rule.id }, data: { lastRunAt: now } });
      return applied ? ("applied" as const) : ("skipped" as const);
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn({ err, ruleId: rule.id, ticketId }, "Regel konnte nicht ausgeführt werden");
    await prisma.automationRuleExecution.createMany({ data: [{ id: randomUUID(), ...base, dedupeKey: options.dedupeKey, status: "FAILED", summary: [], error: message.slice(0, 1000) || "Unbekannter Fehler", at: now }], skipDuplicates: true });
    return "failed";
  }
}

async function activeRules(trigger: AutomationTrigger): Promise<ParsedRule[]> {
  const rows = await prisma.automationRule.findMany({ where: { trigger, isActive: true }, orderBy: [{ position: "asc" }, { createdAt: "asc" }] });
  const rules: ParsedRule[] = [];
  for (const row of rows) {
    const parsed = parseRule(row);
    if ("invalid" in parsed) logger.warn({ ruleId: row.id, reason: parsed.invalid }, "Regel übersprungen");
    else rules.push(parsed);
  }
  return rules;
}

export type EventRuleInput = {
  eventId: string;
  ticketId: string;
  /** Nur „Ticket aktualisiert“: geänderte Felder. */
  fields?: string[];
  /** Nur „Kundennachricht eingegangen“: die Nachricht. */
  commentId?: string;
  causedByRuleId?: string;
};

/** Ereignis-Regeln (Outbox-Handler): in Reihenfolge; jede Regel sieht das Ticket nach den Änderungen der vorigen. */
export async function runEventRules(trigger: Exclude<AutomationTrigger, "TIME_ELAPSED">, event: EventRuleInput, now?: Date): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  // Schleifenschutz: Änderungen einer Regel lösen keine Regeln aus.
  if (event.causedByRuleId) return counts;
  const rules = await activeRules(trigger);
  if (rules.length === 0) return counts;
  let text: string | undefined;
  if (trigger === "CUSTOMER_MESSAGE" && event.commentId) {
    const comment = await prisma.comment.findUnique({ where: { id: event.commentId }, select: { bodyText: true, authorType: true } });
    if (comment?.authorType !== "CONTACT") return counts;
    text = comment.bodyText;
  }
  for (const rule of rules) {
    if (trigger === "TICKET_UPDATED" && rule.triggerConfig.fields?.length && !rule.triggerConfig.fields.some((f) => event.fields?.includes(f))) continue;
    // Je Regel die aktuelle Zeit: Im Verlauf stehen die Wirkungen der Regeln so in ihrer Reihenfolge.
    const outcome = await executeRule(rule, event.ticketId, { trigger, dedupeKey: `${rule.id}:${event.ticketId}:event:${event.eventId}`, now: now ?? new Date(), text });
    counts[outcome] = (counts[outcome] ?? 0) + 1;
    if (outcome === "ineligible") break;
  }
  return counts;
}

/** Vorauswahl der Tickets für einen zeitbasierten Auslöser in der Datenbank (genau geprüft wird danach). */
function timeCandidateWhere(trigger: TimeTrigger, now: Date): Prisma.TicketWhereInput {
  const base: Prisma.TicketWhereInput = { deletedAt: null, mergedIntoId: null, status: { in: ACTIVE_STATUSES } };
  const before = (amount: number, unit: Parameters<typeof minimumDurationMs>[1]) => new Date(now.getTime() - minimumDurationMs(amount, unit));
  switch (trigger.kind) {
    case "STATUS_SINCE":
      return { deletedAt: null, mergedIntoId: null, status: trigger.status, statusChangedAt: { lte: before(trigger.amount, trigger.unit) } };
    case "CUSTOMER_WAITING":
      return { ...base, lastCustomerMessageAt: { lte: before(trigger.amount, trigger.unit) } };
    case "NO_CUSTOMER_REPLY":
      return { ...base, lastAgentReplyAt: { lte: before(trigger.amount, trigger.unit) } };
    case "NO_ACTIVITY":
      return { ...base, updatedAt: { lte: before(trigger.amount, trigger.unit) } };
    case "SLA_DUE_IN": {
      const horizon = new Date(now.getTime() + (trigger.unit === "HOURS" ? trigger.amount * 3_600_000 : trigger.amount * 60_000));
      return { ...base, OR: [{ firstRespondedAt: null, firstResponseDueAt: { lte: horizon } }, { slaPausedAt: null, resolutionDueAt: { lte: horizon } }] };
    }
    case "FOLLOW_UP_DUE":
      return { ...base, followUpAt: { lte: now } };
  }
}

/**
 * Zeitbasierte Regeln (Job `rules.time`, alle 5 Minuten, unter Datenbanksperre): je Regel, Ticket und Zeitraum
 * höchstens eine Ausführung (Schlüssel aus dem Bezugszeitpunkt, z. B. dem letzten Statuswechsel).
 */
export async function processTimeRules(now = new Date()): Promise<Record<string, number>> {
  const outcome = await withAdvisoryLock("rules.time", async () => {
    const counts: Record<string, number> = {};
    for (const rule of await activeRules("TIME_ELAPSED")) {
      const trigger = rule.triggerConfig.time!;
      const candidates = await prisma.ticket.findMany({ where: timeCandidateWhere(trigger, now), select: { id: true }, orderBy: { updatedAt: "asc" }, take: TIME_RULE_BATCH });
      for (const { id } of candidates) {
        const ticket = await loadRuleTicket(prisma, id);
        if (!ticket || !ruleEligible(ticket)) continue;
        const state = timeTriggerState(trigger, ticket, now);
        if (!state.due || !state.periodKey) continue;
        const result = await executeRule(rule, id, { trigger: "TIME_ELAPSED", dedupeKey: `${rule.id}:${id}:time:${state.periodKey}`, now, timeState: state });
        if (result !== "duplicate" && result !== "nomatch") counts[result] = (counts[result] ?? 0) + 1;
      }
    }
    return counts;
  });
  return outcome.acquired ? outcome.result : {};
}

// ───────────────────────────── Testen (Trockenlauf) ─────────────────────────────

export type DryRunResult = {
  ticket: { id: string; number: number; subject: string };
  eligible: boolean;
  conditions: { group: "all" | "any"; index: number; matched: boolean }[];
  conditionsMatched: boolean;
  time: { anchor: Date | null; dueAt: Date | null; due: boolean; alreadyExecuted: boolean } | null;
  /** Würde die Regel jetzt ausgeführt? (Bei Ereignis-Regeln: beim nächsten passenden Ereignis.) */
  wouldRun: boolean;
  steps: PlannedStep[];
  notes: string[];
};

/** „Testen“: Bedingungen und geplante Aktionen für ein Ticket – ohne etwas zu ändern. */
export async function dryRunRule(rule: ParsedRule, ticket: RuleTicket, now: Date, text?: string): Promise<DryRunResult> {
  const notes: string[] = [];
  const eligible = ruleEligible(ticket);
  if (!eligible) notes.push("Regeln wirken nicht auf geschlossene, zusammengeführte oder gelöschte Tickets.");
  const evaluation = evaluateConditions(rule.conditions, { ticket, text: text ?? ticket.description, now });
  let time: DryRunResult["time"] = null;
  let timeOk = true;
  if (rule.trigger === "TIME_ELAPSED" && rule.triggerConfig.time) {
    const state = timeTriggerState(rule.triggerConfig.time, ticket, now);
    const alreadyExecuted = state.periodKey ? Boolean(await prisma.automationRuleExecution.findUnique({ where: { dedupeKey: `${rule.id}:${ticket.id}:time:${state.periodKey}` }, select: { id: true } })) : false;
    time = { anchor: state.anchor, dueAt: state.dueAt, due: state.due, alreadyExecuted };
    timeOk = state.due && !alreadyExecuted;
    if (!state.anchor) notes.push("Der Zeitpunkt trifft auf dieses Ticket derzeit nicht zu.");
    else if (!state.due) notes.push("Die Zeit ist noch nicht abgelaufen.");
    else if (alreadyExecuted) notes.push("Für diesen Zeitraum wurde die Regel bereits ausgeführt.");
  } else if (rule.trigger === "TICKET_UPDATED" && rule.triggerConfig.fields?.length) {
    notes.push("Ausgeführt wird nur, wenn sich eines der gewählten Felder ändert.");
  }
  const timeState = rule.trigger === "TIME_ELAPSED" && rule.triggerConfig.time ? timeTriggerState(rule.triggerConfig.time, ticket, now) : null;
  const plan = await planRule(prisma, rule, ticket, { now, timeState });
  return {
    ticket: { id: ticket.id, number: ticket.number, subject: ticket.subject },
    eligible,
    conditions: evaluation.results.map((r) => ({ group: r.group, index: r.index, matched: r.matched })),
    conditionsMatched: evaluation.matched,
    time,
    wouldRun: eligible && evaluation.matched && timeOk,
    steps: plan.steps,
    notes,
  };
}
