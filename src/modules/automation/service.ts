import type { Prisma } from "@/generated/prisma/client";
import type { Ctx } from "@/lib/context";
import { inTransaction, prisma } from "@/lib/db";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { sanitizeRichText } from "@/lib/html";
import { audit } from "@/modules/audit/audit";
import { assertCan, orgScopeWhere } from "@/modules/auth/permissions";
import { dryRunRule, loadRuleTicket, parseRule } from "./engine";
import { ruleSchema, type RuleData, type RulePatch, type testRuleSchema } from "./schemas";
import type { z } from "zod";

/**
 * Verwaltung → „Regeln“: anlegen, ändern, ein- und ausschalten, sortieren, duplizieren, löschen, testen und das
 * Ausführungsprotokoll. Nur Administratoren (`automation.manage`); jede Änderung steht im Audit-Log.
 */

const ruleSelect = {
  id: true,
  name: true,
  description: true,
  isActive: true,
  position: true,
  trigger: true,
  triggerConfig: true,
  conditions: true,
  actions: true,
  allowCustomerEmail: true,
  allowAutoSolve: true,
  lastRunAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.AutomationRuleSelect;

/** Notizen werden wie jeder Editor-Inhalt bereinigt, bevor sie gespeichert werden. */
function cleanRule(data: RuleData): RuleData {
  return {
    ...data,
    actions: data.actions.map((a) => {
      if (a.type !== "ADD_NOTE") return a;
      const bodyHtml = sanitizeRichText(a.bodyHtml);
      if (!bodyHtml.replace(/<[^>]*>/g, "").trim()) throw new ValidationError("Die interne Notiz der Regel ist leer.");
      return { ...a, bodyHtml };
    }),
  };
}

function toJson(data: RuleData) {
  return {
    name: data.name,
    description: data.description,
    isActive: data.isActive,
    trigger: data.trigger,
    triggerConfig: data.triggerConfig as Prisma.InputJsonValue,
    conditions: data.conditions as Prisma.InputJsonValue,
    actions: data.actions as Prisma.InputJsonValue,
    allowCustomerEmail: data.allowCustomerEmail,
    allowAutoSolve: data.allowAutoSolve,
  };
}

export async function listRules(ctx: Ctx) {
  assertCan(ctx, "automation.manage");
  const since = new Date(Date.now() - 7 * 86_400_000);
  const [rules, stats] = await Promise.all([
    prisma.automationRule.findMany({ orderBy: [{ position: "asc" }, { createdAt: "asc" }], select: ruleSelect }),
    prisma.automationRuleExecution.groupBy({ by: ["ruleId", "status"], where: { at: { gte: since } }, _count: { _all: true } }),
  ]);
  return rules.map((r) => {
    const parsed = parseRule({ ...r, roundRobinLastUserId: null });
    const count = (status: string) => stats.find((s) => s.ruleId === r.id && s.status === status)?._count._all ?? 0;
    return {
      ...r,
      /** Gespeicherte Regel ist (nach einer Programmänderung) ungültig – sie wird nicht ausgeführt. */
      invalid: "invalid" in parsed ? parsed.invalid : null,
      /** Ausführungen der letzten 7 Tage. */
      recent: { applied: count("APPLIED"), skipped: count("SKIPPED"), failed: count("FAILED") },
    };
  });
}
export type RuleItem = Awaited<ReturnType<typeof listRules>>[number];

export async function createRule(ctx: Ctx, input: RuleData) {
  assertCan(ctx, "automation.manage");
  const data = cleanRule(input);
  return inTransaction(prisma, async (tx) => {
    const last = await tx.automationRule.aggregate({ _max: { position: true } });
    const rule = await tx.automationRule.create({ data: { ...toJson(data), position: (last._max.position ?? 0) + 10, createdById: ctx.user?.id ?? null, updatedById: ctx.user?.id ?? null }, select: { id: true } });
    await audit(tx, ctx, { action: "rule.create", entityType: "automation_rule", entityId: rule.id, metadata: { name: data.name, trigger: data.trigger, isActive: data.isActive, allowCustomerEmail: data.allowCustomerEmail, allowAutoSolve: data.allowAutoSolve } });
    return rule;
  });
}

export async function updateRule(ctx: Ctx, id: string, patch: RulePatch) {
  assertCan(ctx, "automation.manage");
  return inTransaction(prisma, async (tx) => {
    const before = await tx.automationRule.findUnique({ where: { id }, select: ruleSelect });
    if (!before) throw new NotFoundError("Regel");
    // Geprüft wird die vollständige Regel nach der Änderung – auch beim bloßen Einschalten.
    const merged = ruleSchema.safeParse({ ...before, ...patch });
    if (!merged.success) throw new ValidationError(merged.error.issues[0]?.message ?? "Die Regel ist ungültig.", merged.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
    const data = cleanRule(merged.data);
    await tx.automationRule.update({ where: { id }, data: { ...toJson(data), updatedById: ctx.user?.id ?? null } });
    const changed = (Object.keys(patch) as (keyof RulePatch)[]).filter((k) => JSON.stringify(before[k as keyof typeof before]) !== JSON.stringify(data[k as keyof RuleData]));
    const flags = Object.fromEntries((["isActive", "allowCustomerEmail", "allowAutoSolve"] as const).filter((k) => changed.includes(k)).map((k) => [k, data[k]]));
    await audit(tx, ctx, { action: "rule.update", entityType: "automation_rule", entityId: id, metadata: { name: data.name, changed, ...flags } });
    return { id };
  });
}

export async function duplicateRule(ctx: Ctx, id: string) {
  assertCan(ctx, "automation.manage");
  const source = await prisma.automationRule.findUnique({ where: { id }, select: ruleSelect });
  if (!source) throw new NotFoundError("Regel");
  // Die Kopie ist ausgeschaltet und ohne Freigaben – sie wirkt erst, wenn jemand sie bewusst einschaltet.
  return inTransaction(prisma, async (tx) => {
    await tx.automationRule.updateMany({ where: { position: { gt: source.position } }, data: { position: { increment: 1 } } });
    const copy = await tx.automationRule.create({
      data: {
        name: `${source.name} (Kopie)`.slice(0, 120),
        description: source.description,
        isActive: false,
        position: source.position + 1,
        trigger: source.trigger,
        triggerConfig: source.triggerConfig as Prisma.InputJsonValue,
        conditions: source.conditions as Prisma.InputJsonValue,
        actions: source.actions as Prisma.InputJsonValue,
        allowCustomerEmail: false,
        allowAutoSolve: false,
        createdById: ctx.user?.id ?? null,
        updatedById: ctx.user?.id ?? null,
      },
      select: { id: true },
    });
    await audit(tx, ctx, { action: "rule.create", entityType: "automation_rule", entityId: copy.id, metadata: { name: `${source.name} (Kopie)`, duplicateOf: source.name, isActive: false } });
    return copy;
  });
}

export async function deleteRule(ctx: Ctx, id: string) {
  assertCan(ctx, "automation.manage");
  return inTransaction(prisma, async (tx) => {
    const rule = await tx.automationRule.findUnique({ where: { id }, select: { name: true } });
    if (!rule) throw new NotFoundError("Regel");
    // Nachrichten der Regel bleiben im Verlauf (mit dem Namen der Regel); das Ausführungsprotokoll entfällt.
    await tx.automationRule.delete({ where: { id } });
    await audit(tx, ctx, { action: "rule.delete", entityType: "automation_rule", entityId: id, metadata: { name: rule.name } });
  });
}

/** Neue Reihenfolge (Ziehen und Ablegen): genau die übergebenen Regeln in dieser Folge. */
export async function reorderRules(ctx: Ctx, ids: string[]) {
  assertCan(ctx, "automation.manage");
  return inTransaction(prisma, async (tx) => {
    const existing = await tx.automationRule.findMany({ select: { id: true } });
    const known = new Set(existing.map((r) => r.id));
    if (new Set(ids).size !== ids.length || ids.length !== known.size || ids.some((id) => !known.has(id))) {
      throw new ValidationError("Die Reihenfolge muss alle Regeln genau einmal enthalten. Bitte neu laden.");
    }
    for (const [index, id] of ids.entries()) await tx.automationRule.update({ where: { id }, data: { position: (index + 1) * 10 } });
    await audit(tx, ctx, { action: "rule.reorder", entityType: "automation_rule", entityId: ids[0]!, metadata: { count: ids.length } });
  });
}

/** Letzte Ausführungen einer Regel (Ticketnummer und Betreff nur aus dem Kundenumfang des Betrachters). */
export async function listRuleExecutions(ctx: Ctx, id: string, limit = 50) {
  assertCan(ctx, "automation.manage");
  const rule = await prisma.automationRule.findUnique({ where: { id }, select: { id: true } });
  if (!rule) throw new NotFoundError("Regel");
  const rows = await prisma.automationRuleExecution.findMany({
    where: { ruleId: id },
    orderBy: { at: "desc" },
    take: limit,
    include: { ticket: { select: { number: true, subject: true, organizationId: true, deletedAt: true } } },
  });
  const scope = orgScopeWhere(ctx).organizationId?.in;
  return rows.map((r) => {
    const visible = r.ticket && !r.ticket.deletedAt && (!scope || scope.includes(r.ticket.organizationId));
    return {
      id: r.id,
      at: r.at,
      status: r.status,
      trigger: r.trigger,
      ticketNumber: r.ticketNumber,
      ticketSubject: visible ? r.ticket!.subject : null,
      summary: (Array.isArray(r.summary) ? r.summary : []) as { type: string; outcome: "apply" | "noop" | "skip"; detail: string }[],
      error: r.error,
    };
  });
}
export type RuleExecutionItem = Awaited<ReturnType<typeof listRuleExecutions>>[number];

/** „Testen“: eine (auch ungespeicherte) Regel gegen ein vorhandenes Ticket – nur lesend. */
export async function testRule(ctx: Ctx, input: z.output<typeof testRuleSchema>, now = new Date()) {
  assertCan(ctx, "automation.manage");
  const parsed = ruleSchema.safeParse({ name: input.rule.name || "Test", ...input.rule });
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0]?.message ?? "Die Regel ist ungültig.", parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  const ref = input.ticket.replace(/^#/, "");
  const found = await prisma.ticket.findFirst({ where: { AND: [/^\d{1,9}$/.test(ref) ? { number: Number(ref) } : { id: ref }, orgScopeWhere(ctx)] }, select: { id: true } });
  if (!found) throw new NotFoundError("Ticket");
  const ticket = (await loadRuleTicket(prisma, found.id))!;
  const stored = input.ruleId ? await prisma.automationRule.findUnique({ where: { id: input.ruleId }, select: { id: true, roundRobinLastUserId: true } }) : null;
  const ruleId = stored?.id ?? "test";
  let text: string | undefined;
  if (parsed.data.trigger === "CUSTOMER_MESSAGE") {
    const last = await prisma.comment.findFirst({ where: { ticketId: ticket.id, authorType: "CONTACT" }, orderBy: { createdAt: "desc" }, select: { bodyText: true } });
    text = last?.bodyText;
  }
  const data = cleanRule(parsed.data);
  return dryRunRule({ id: ruleId, name: data.name, trigger: data.trigger, triggerConfig: data.triggerConfig, conditions: data.conditions, actions: data.actions, allowCustomerEmail: data.allowCustomerEmail, allowAutoSolve: data.allowAutoSolve, roundRobinLastUserId: stored?.roundRobinLastUserId ?? null }, ticket, now, text);
}
export type RuleTestResult = Awaited<ReturnType<typeof testRule>>;

/** Auswahllisten für den Regel-Editor (alle Kunden, Kategorien, Mitarbeiter, SLA-Richtlinien, Antwortvorlagen). */
export async function ruleOptions(ctx: Ctx) {
  assertCan(ctx, "automation.manage");
  const [organizations, categories, users, slaPolicies, templates] = await Promise.all([
    prisma.organization.findMany({ orderBy: { name: "asc" }, take: 2000, select: { id: true, name: true, isActive: true } }),
    prisma.category.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true, isActive: true } }),
    prisma.user.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, isActive: true } }),
    prisma.slaPolicy.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.replyTemplate.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true, isActive: true } }),
  ]);
  return { organizations, categories, users, slaPolicies, templates };
}
export type RuleOptions = Awaited<ReturnType<typeof ruleOptions>>;
