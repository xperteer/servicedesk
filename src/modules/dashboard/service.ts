import type { Prisma } from "@/generated/prisma/client";
import type { TicketPriority } from "@/generated/prisma/enums";
import type { Ctx } from "@/lib/context";
import { addDays, businessDay, startOfBusinessDay } from "@/lib/dates";
import { prisma } from "@/lib/db";
import { ACTIVE_STATUSES, PRIORITY_ORDER } from "@/lib/labels";
import { assertCan, can, orgScopeWhere, requireUser } from "@/modules/auth/permissions";

/**
 * Kennzahlen der Startseite, wie sie Helpdesk-Systeme (Freshdesk, Zendesk) zeigen: Eingang und Lösungen heute und in
 * den letzten sieben Tagen, offene Tickets nach Priorität, Fälligkeiten, eigene Wiedervorlagen, neue Kundenantworten
 * auf eigene Tickets und – mit dem Recht für Auswertungen – die Kundenzufriedenheit und die Lösungsarten der letzten 30 Tage.
 * Alles im Kundenumfang des Benutzers; Papierkorb zählt nicht.
 */

const TREND_DAYS = 7;
const LIST_LIMIT = 6;

const dayLabel = new Intl.DateTimeFormat("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", timeZone: "Europe/Berlin" });

const listSelect = {
  id: true,
  number: true,
  subject: true,
  status: true,
  priority: true,
  dueAt: true,
  followUpAt: true,
  followUpNote: true,
  lastCustomerMessageAt: true,
  organization: { select: { name: true } },
  assignee: { select: { name: true } },
} as const;

export async function getDashboard(ctx: Ctx, now: Date = new Date()) {
  assertCan(ctx, "ticket.read");
  const me = requireUser(ctx);
  const scope = { deletedAt: null, ...orgScopeWhere(ctx) };
  const active = { ...scope, status: { in: ACTIVE_STATUSES } };

  const today = businessDay(now);
  const days = Array.from({ length: TREND_DAYS }, (_, i) => addDays(today, i - (TREND_DAYS - 1)));
  const starts = [...days, addDays(today, 1)].map(startOfBusinessDay);
  const from = starts[0]!;
  const endOfToday = starts.at(-1)!;
  const since30 = new Date(now.getTime() - 30 * 86_400_000);

  const [created, solved, priorities, overdue, dueToday, dueItems, followUps, replies, replyCount, csat] = await Promise.all([
    prisma.ticket.findMany({ where: { ...scope, createdAt: { gte: from } }, select: { createdAt: true }, take: 20_000 }),
    prisma.ticket.findMany({ where: { ...scope, solvedAt: { gte: from } }, select: { solvedAt: true }, take: 20_000 }),
    prisma.ticket.groupBy({ by: ["priority"], where: active, _count: { _all: true } }),
    prisma.ticket.count({ where: { ...active, dueAt: { lt: now } } }),
    prisma.ticket.count({ where: { ...active, dueAt: { gte: now, lt: endOfToday } } }),
    prisma.ticket.findMany({ where: { ...active, dueAt: { lt: endOfToday } }, orderBy: { dueAt: "asc" }, take: LIST_LIMIT, select: listSelect }),
    prisma.ticket.findMany({ where: { ...active, assigneeId: me.id, followUpAt: { lt: endOfToday } }, orderBy: { followUpAt: "asc" }, take: LIST_LIMIT, select: listSelect }),
    prisma.ticket.findMany({ where: unansweredWhere(active, me.id), orderBy: { lastCustomerMessageAt: "desc" }, take: LIST_LIMIT, select: listSelect }),
    prisma.ticket.count({ where: unansweredWhere(active, me.id) }),
    can(ctx, "report.read")
      ? prisma.satisfactionSurvey.groupBy({ by: ["rating"], where: { respondedAt: { gte: since30 }, rating: { not: null }, ticket: { deletedAt: null }, ...orgScopeWhere(ctx) }, _count: { _all: true } })
      : Promise.resolve(null),
  ]);

  const bucket = (at: Date | null) => (at ? starts.findIndex((s, i) => i < days.length && at >= s && at < starts[i + 1]!) : -1);
  const trend = days.map((day, i) => ({ key: day, label: dayLabel.format(starts[i]!), start: starts[i]!.toISOString(), end: starts[i + 1]!.toISOString(), created: 0, solved: 0, backlog: 0 }));
  for (const t of created) {
    const i = bucket(t.createdAt);
    if (i >= 0) trend[i]!.created++;
  }
  for (const t of solved) {
    const i = bucket(t.solvedAt);
    if (i >= 0) trend[i]!.solved++;
  }

  const byPriority = Object.fromEntries(PRIORITY_ORDER.map((p) => [p, 0])) as Record<TicketPriority, number>;
  for (const row of priorities) byPriority[row.priority] = row._count._all;

  const satisfaction = csat
    ? (() => {
        const count = (r: string) => csat.find((c) => c.rating === r)?._count._all ?? 0;
        const satisfied = count("SATISFIED");
        const neutral = count("NEUTRAL");
        const unsatisfied = count("UNSATISFIED");
        const total = satisfied + neutral + unsatisfied;
        return { satisfied, neutral, unsatisfied, total, score: total > 0 ? Math.round((satisfied / total) * 100) : null };
      })()
    : null;

  const resolutions = can(ctx, "report.read") ? await resolutionBreakdown({ ...scope, solvedAt: { gte: since30 } }) : null;

  return {
    today: { created: trend.at(-1)!.created, solved: trend.at(-1)!.solved, start: starts[days.length - 1]!.toISOString() },
    trend,
    byPriority,
    due: { overdue, today: dueToday, items: dueItems },
    followUps,
    customerReplies: { count: replyCount, items: replies },
    satisfaction,
    resolutions,
  };
}

export type ResolutionBreakdown = { total: number; withoutCode: number; items: { id: string; name: string; count: number }[] };

/** Gelöste Tickets nach Lösungsart (docs/LOESUNG.md) – absteigend, ohne Lösungsart gesondert gezählt. */
async function resolutionBreakdown(where: Prisma.TicketWhereInput): Promise<ResolutionBreakdown> {
  const grouped = await prisma.ticket.groupBy({ by: ["resolutionCodeId"], where, _count: { _all: true } });
  const rows = grouped.map((r) => ({ resolutionCodeId: r.resolutionCodeId as string | null, _count: { _all: r._count._all } }));
  const ids = rows.map((r) => r.resolutionCodeId).filter((id): id is string => Boolean(id));
  const codes: { id: string; name: string }[] = ids.length ? await prisma.resolutionCode.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
  const items = rows
    .filter((r) => r.resolutionCodeId)
    .map((r) => ({ id: r.resolutionCodeId!, name: codes.find((c) => c.id === r.resolutionCodeId)?.name ?? "–", count: r._count._all }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "de"));
  const withoutCode = rows.find((r) => !r.resolutionCodeId)?._count._all ?? 0;
  return { total: items.reduce((a, i) => a + i.count, 0) + withoutCode, withoutCode, items };
}

/** Eigene Tickets, auf die der Kunde nach der letzten Antwort geschrieben hat (wie „Neue Nachricht“ in der Liste). */
function unansweredWhere<T extends object>(active: T, userId: string) {
  return {
    ...active,
    assigneeId: userId,
    lastCustomerMessageAt: { not: null },
    OR: [{ lastAgentReplyAt: null }, { lastCustomerMessageAt: { gt: prisma.ticket.fields.lastAgentReplyAt } }],
  };
}

export type Dashboard = Awaited<ReturnType<typeof getDashboard>>;
