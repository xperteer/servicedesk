import type { Prisma } from "@/generated/prisma/client";
import type { Ctx } from "@/lib/context";
import { ACTIVE_STATUSES } from "@/lib/labels";
import { orgScopeWhere } from "@/modules/auth/permissions";
import type { TicketFilter, TicketSortField } from "./schemas";
import { SLA_AT_RISK_MINUTES } from "./sla";

/**
 * Übersetzt einen validierten Ticketfilter in eine Prisma-Bedingung.
 * Die Einschränkung auf zulässige Kunden wird hier immer ergänzt – es gibt keinen
 * Weg, eine Ticketliste ohne Kundentrennung abzufragen.
 */
export function buildTicketWhere(
  filter: TicketFilter,
  ctx: Ctx,
  options: { now?: Date; textMatchIds?: string[]; ticketNumber?: number | null } = {},
): Prisma.TicketWhereInput {
  const now = options.now ?? new Date();
  // Papierkorb: gelöschte Tickets erscheinen ausschließlich mit `trash: true` – dann nur sie.
  const and: Prisma.TicketWhereInput[] = [orgScopeWhere(ctx), filter.trash ? { deletedAt: { not: null } } : { deletedAt: null }];

  if (!filter.includeMerged) and.push({ mergedIntoId: null });
  if (filter.status?.length) and.push({ status: { in: filter.status } });
  if (filter.priority?.length) and.push({ priority: { in: filter.priority } });
  if (filter.organizationId?.length) and.push({ organizationId: { in: filter.organizationId } });
  if (filter.billingStatus?.length) and.push({ billingStatus: { in: filter.billingStatus } });

  if (filter.assignee?.length) {
    const ids = filter.assignee.filter((a) => a !== "none" && a !== "me");
    if (filter.assignee.includes("me") && ctx.user) ids.push(ctx.user.id);
    const or: Prisma.TicketWhereInput[] = [];
    if (ids.length) or.push({ assigneeId: { in: ids } });
    if (filter.assignee.includes("none")) or.push({ assigneeId: null });
    and.push(or.length ? { OR: or } : { id: "__none__" });
  }

  if (filter.categoryId?.length) {
    const ids = filter.categoryId.filter((c) => c !== "none");
    const or: Prisma.TicketWhereInput[] = [];
    if (ids.length) or.push({ categoryId: { in: ids } });
    if (filter.categoryId.includes("none")) or.push({ categoryId: null });
    and.push({ OR: or });
  }

  if (filter.tags?.length) {
    and.push({ tags: { some: { tag: { name: { in: filter.tags } } } } });
  }

  if (filter.createdFrom) and.push({ createdAt: { gte: new Date(filter.createdFrom) } });
  if (filter.createdTo) and.push({ createdAt: { lte: new Date(filter.createdTo) } });
  if (filter.solvedFrom) and.push({ solvedAt: { gte: new Date(filter.solvedFrom) } });
  if (filter.solvedTo) and.push({ solvedAt: { lte: new Date(filter.solvedTo) } });
  if (filter.channel?.length) and.push({ channel: { in: filter.channel } });
  if (filter.reopened) and.push({ reopenCount: { gt: 0 } });
  if (filter.inactiveDays) and.push({ updatedAt: { lte: new Date(now.getTime() - filter.inactiveDays * 86_400_000) } });

  if (filter.followUp === "due") and.push({ followUpAt: { lte: now } });
  if (filter.followUp === "scheduled") and.push({ followUpAt: { gt: now } });

  if (filter.sla) {
    const active: Prisma.TicketWhereInput = { status: { in: ACTIVE_STATUSES } };
    // Entspricht der Ableitung in slaState(): eine offene Erstreaktion läuft auch während einer Pause weiter.
    const frBreached: Prisma.TicketWhereInput = { firstRespondedAt: null, firstResponseDueAt: { lte: now } };
    const resBreached: Prisma.TicketWhereInput = { slaPausedAt: null, resolutionDueAt: { lte: now } };
    if (filter.sla === "breached") {
      and.push(active, { OR: [frBreached, resBreached] });
    } else {
      const frSoon = new Date(now.getTime() + SLA_AT_RISK_MINUTES.firstResponse * 60_000);
      const resSoon = new Date(now.getTime() + SLA_AT_RISK_MINUTES.resolution * 60_000);
      and.push(active, {
        OR: [
          { firstRespondedAt: null, firstResponseDueAt: { gt: now, lte: frSoon } },
          { slaPausedAt: null, resolutionDueAt: { gt: now, lte: resSoon } },
        ],
        NOT: { OR: [frBreached, resBreached] },
      });
    }
  }

  if (filter.due) {
    const week = new Date(now.getTime() + 7 * 86_400_000);
    and.push({ status: { in: ACTIVE_STATUSES } }, filter.due === "overdue" ? { dueAt: { lte: now } } : { dueAt: { gt: now, lte: week } });
  }

  if (filter.q) {
    const or: Prisma.TicketWhereInput[] = [{ subject: { contains: filter.q, mode: "insensitive" } }];
    if (options.ticketNumber != null) or.push({ number: options.ticketNumber });
    if (options.textMatchIds?.length) or.push({ id: { in: options.textMatchIds } });
    and.push({ OR: or });
  }

  return { AND: and };
}

export function buildTicketOrderBy(sort: TicketSortField, dir: "asc" | "desc"): Prisma.TicketOrderByWithRelationInput[] {
  const tieBreak: Prisma.TicketOrderByWithRelationInput = { number: "desc" };
  switch (sort) {
    case "organization":
      return [{ organization: { name: dir } }, tieBreak];
    case "assignee":
      return [{ assignee: { name: dir } }, tieBreak];
    case "resolutionDueAt":
      return [{ resolutionDueAt: { sort: dir, nulls: "last" } }, tieBreak];
    case "number":
      return [{ number: dir }];
    case "deletedAt":
      return [{ deletedAt: { sort: dir, nulls: "last" } }, tieBreak];
    default:
      return [{ [sort]: dir }, tieBreak];
  }
}
