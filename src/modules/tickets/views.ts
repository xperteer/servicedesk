import type { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { ForbiddenError, NotFoundError } from "@/lib/errors";
import { ACTIVE_STATUSES } from "@/lib/labels";
import { audit } from "@/modules/audit/audit";
import { assertCan, can, hasOrgAccess, requireUser } from "@/modules/auth/permissions";
import { countTickets } from "./service";
import { ticketFilterSchema, type TicketFilter, type TicketSortField, type updateViewSchema, type viewSchema } from "./schemas";

/** Fest eingebaute Standardansichten (werden vom Basis-Seed angelegt, nicht löschbar). */
export const SYSTEM_VIEWS: { systemKey: string; name: string; filter: TicketFilter; sortField: TicketSortField; sortDir: "asc" | "desc" }[] = [
  { systemKey: "my_unsolved", name: "Meine ungelösten Tickets", filter: { assignee: ["me"], status: ACTIVE_STATUSES }, sortField: "updatedAt", sortDir: "desc" },
  { systemKey: "unassigned", name: "Nicht zugewiesen", filter: { assignee: ["none"], status: ACTIVE_STATUSES }, sortField: "createdAt", sortDir: "asc" },
  { systemKey: "all_unsolved", name: "Alle ungelösten Tickets", filter: { status: ACTIVE_STATUSES }, sortField: "updatedAt", sortDir: "desc" },
  { systemKey: "pending", name: "Wartet auf Kunde", filter: { status: ["PENDING"] }, sortField: "updatedAt", sortDir: "asc" },
  { systemKey: "followup_due", name: "Wiedervorlage fällig", filter: { followUp: "due" }, sortField: "updatedAt", sortDir: "asc" },
  { systemKey: "due_overdue", name: "Fälligkeit erreicht", filter: { due: "overdue" }, sortField: "updatedAt", sortDir: "asc" },
  { systemKey: "sla_breached", name: "SLA verletzt", filter: { sla: "breached" }, sortField: "resolutionDueAt", sortDir: "asc" },
  { systemKey: "sla_at_risk", name: "SLA gefährdet", filter: { sla: "atRisk" }, sortField: "resolutionDueAt", sortDir: "asc" },
  { systemKey: "unbilled", name: "Abrechnung offen", filter: { billingStatus: ["OPEN", "APPROVED"] }, sortField: "updatedAt", sortDir: "desc" },
  { systemKey: "recently_solved", name: "Kürzlich gelöst", filter: { status: ["SOLVED"] }, sortField: "updatedAt", sortDir: "desc" },
  { systemKey: "all", name: "Alle Tickets", filter: {}, sortField: "updatedAt", sortDir: "desc" },
];

type ViewData = z.output<typeof viewSchema>;
type ViewPatch = z.output<typeof updateViewSchema>;

function parseFilter(value: unknown): TicketFilter {
  const parsed = ticketFilterSchema.safeParse(value);
  return parsed.success ? parsed.data : {};
}

export async function listViews(ctx: Ctx) {
  assertCan(ctx, "ticket.read");
  const user = requireUser(ctx);
  const all = await prisma.ticketView.findMany({
    where: { OR: [{ ownerId: null }, { ownerId: user.id }] },
    orderBy: [{ position: "asc" }, { name: "asc" }],
  });
  // Gemeinsame Ansichten, die auf nicht zugängliche Kunden filtern, bleiben eingeschränkten Benutzern verborgen
  // (Name und Filter würden sonst fremde Kunden verraten).
  const views = all.filter((v) => v.ownerId === user.id || (parseFilter(v.filter).organizationId ?? []).every((id) => hasOrgAccess(ctx.scope, id)));
  const now = new Date();
  const counts = await Promise.all(views.map((v) => countTickets(ctx, parseFilter(v.filter), now)));
  return views.map((v, i) => ({
    id: v.id,
    name: v.name,
    shared: v.ownerId === null,
    isSystem: v.systemKey !== null,
    systemKey: v.systemKey,
    filter: parseFilter(v.filter),
    sortField: v.sortField as TicketSortField,
    sortDir: v.sortDir as "asc" | "desc",
    position: v.position,
    count: counts[i] ?? 0,
    canEdit: v.systemKey === null && (v.ownerId === user.id || can(ctx, "view.manageShared")),
  }));
}
export type TicketViewItem = Awaited<ReturnType<typeof listViews>>[number];

export async function getView(ctx: Ctx, id: string) {
  const user = requireUser(ctx);
  const view = await prisma.ticketView.findFirst({ where: { id, OR: [{ ownerId: null }, { ownerId: user.id }] } });
  if (!view) throw new NotFoundError("Ansicht");
  return { ...view, filter: parseFilter(view.filter), sortField: view.sortField as TicketSortField, sortDir: view.sortDir as "asc" | "desc" };
}

export async function createView(ctx: Ctx, input: ViewData) {
  assertCan(ctx, "ticket.read");
  const user = requireUser(ctx);
  if (input.shared) assertCan(ctx, "view.manageShared");
  const last = await prisma.ticketView.aggregate({ _max: { position: true } });
  const view = await prisma.ticketView.create({
    data: {
      name: input.name,
      ownerId: input.shared ? null : user.id,
      filter: input.filter as Prisma.InputJsonValue,
      sortField: input.sortField ?? "updatedAt",
      sortDir: input.sortDir ?? "desc",
      position: (last._max.position ?? 0) + 10,
    },
  });
  await audit(prisma, ctx, { action: "view.create", entityType: "ticket_view", entityId: view.id, metadata: { name: view.name, shared: view.ownerId === null } });
  return { id: view.id };
}

async function loadEditable(ctx: Ctx, id: string) {
  const user = requireUser(ctx);
  const view = await prisma.ticketView.findUnique({ where: { id } });
  if (!view || (view.ownerId !== null && view.ownerId !== user.id)) throw new NotFoundError("Ansicht");
  if (view.systemKey) throw new ForbiddenError("Standardansichten können nicht geändert werden.");
  if (view.ownerId === null) assertCan(ctx, "view.manageShared");
  return view;
}

export async function updateView(ctx: Ctx, id: string, patch: ViewPatch) {
  const view = await loadEditable(ctx, id);
  const user = requireUser(ctx);
  if (patch.shared === true) assertCan(ctx, "view.manageShared");
  await prisma.ticketView.update({
    where: { id: view.id },
    data: {
      name: patch.name,
      filter: patch.filter as Prisma.InputJsonValue | undefined,
      sortField: patch.sortField,
      sortDir: patch.sortDir,
      position: patch.position,
      ...(patch.shared === undefined ? {} : { ownerId: patch.shared ? null : user.id }),
    },
  });
  await audit(prisma, ctx, { action: "view.update", entityType: "ticket_view", entityId: view.id, metadata: { name: patch.name ?? view.name } });
  return { id: view.id };
}

export async function deleteView(ctx: Ctx, id: string) {
  const view = await loadEditable(ctx, id);
  await prisma.ticketView.delete({ where: { id: view.id } });
  await audit(prisma, ctx, { action: "view.delete", entityType: "ticket_view", entityId: view.id, metadata: { name: view.name } });
}
