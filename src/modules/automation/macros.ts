import type { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import type { TicketPriority, TicketStatus } from "@/generated/prisma/enums";
import type { Ctx } from "@/lib/context";
import { inTransaction, prisma } from "@/lib/db";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { sanitizeRichText } from "@/lib/html";
import { PRIORITY_LABEL, STATUS_LABEL } from "@/lib/labels";
import { audit } from "@/modules/audit/audit";
import { assertCan, can, orgScopeWhere, requireUser } from "@/modules/auth/permissions";
import { ticketReference } from "@/modules/mail/acknowledgement";
import { updateTicket } from "@/modules/tickets/service";
import { assertNotInTrash } from "@/modules/tickets/trash";
import { MAX_TICKET_TAGS, renderPlaceholdersHtml } from "./plan";
import { macroActionsSchema, type macroSchema, type MacroActions, type updateMacroSchema } from "./schemas";

/**
 * Makros: benannte Folgen von Aktionen, die ein Mitarbeiter im Ticket (oder für mehrere Tickets in der Liste) von Hand
 * anwendet. Feldänderungen laufen über `updateTicket` – EIN Audit-Eintrag mit `source: "macro"`. Ein Antworttext wird
 * nie gesendet: Er kommt als Entwurf in den Editor, abschicken muss der Mitarbeiter selbst.
 *
 * Persönliche Makros pflegt jeder selbst (`ticket.write`), geteilte nur Administratoren (`automation.manage`).
 */

type MacroData = z.output<typeof macroSchema>;
type MacroPatch = z.output<typeof updateMacroSchema>;

const macroSelect = { id: true, name: true, description: true, ownerId: true, actions: true, isActive: true, position: true, updatedAt: true } satisfies Prisma.MacroSelect;
type MacroRow = Prisma.MacroGetPayload<{ select: typeof macroSelect }>;

function toItem(m: MacroRow, ctx: Ctx) {
  const parsed = macroActionsSchema.safeParse(m.actions);
  return {
    id: m.id,
    name: m.name,
    description: m.description,
    shared: m.ownerId === null,
    isActive: m.isActive,
    position: m.position,
    actions: parsed.success ? parsed.data : null,
    /** Darf der Betrachter das Makro bearbeiten (eigenes bzw. als Administrator ein geteiltes)? */
    canEdit: m.ownerId === null ? can(ctx, "automation.manage") : m.ownerId === ctx.user?.id,
    updatedAt: m.updatedAt,
  };
}
export type MacroItem = ReturnType<typeof toItem>;

function cleanActions(actions: MacroActions): MacroActions {
  if (!actions.text) return actions;
  return { ...actions, text: { ...actions.text, bodyHtml: sanitizeRichText(actions.text.bodyHtml) } };
}

/** Eigene und geteilte Makros; für die Auswahl im Ticket nur aktive. */
export async function listMacros(ctx: Ctx, options: { includeInactive?: boolean } = {}) {
  assertCan(ctx, "ticket.write");
  const user = requireUser(ctx);
  const rows = await prisma.macro.findMany({
    where: { OR: [{ ownerId: null }, { ownerId: user.id }], ...(options.includeInactive ? {} : { isActive: true }) },
    orderBy: [{ position: "asc" }, { name: "asc" }],
    select: macroSelect,
  });
  return rows.map((m) => toItem(m, ctx));
}

async function loadEditable(ctx: Ctx, id: string): Promise<MacroRow> {
  const user = requireUser(ctx);
  const macro = await prisma.macro.findUnique({ where: { id }, select: macroSelect });
  // Fremde persönliche Makros verhalten sich wie „nicht vorhanden“.
  if (!macro || (macro.ownerId !== null && macro.ownerId !== user.id)) throw new NotFoundError("Makro");
  if (macro.ownerId === null && !can(ctx, "automation.manage")) throw new ForbiddenError("Geteilte Makros pflegen nur Administratoren.");
  return macro;
}

export async function createMacro(ctx: Ctx, input: MacroData) {
  assertCan(ctx, "ticket.write");
  const user = requireUser(ctx);
  if (input.shared && !can(ctx, "automation.manage")) throw new ForbiddenError("Geteilte Makros legen nur Administratoren an. Legen Sie ein persönliches Makro an.");
  const macro = await prisma.macro.create({
    data: { name: input.name, description: input.description, ownerId: input.shared ? null : user.id, actions: cleanActions(input.actions) as Prisma.InputJsonValue, isActive: input.isActive, position: input.position },
    select: { id: true },
  });
  await audit(prisma, ctx, { action: "macro.create", entityType: "macro", entityId: macro.id, metadata: { name: input.name, shared: input.shared } });
  return macro;
}

export async function updateMacro(ctx: Ctx, id: string, patch: MacroPatch) {
  assertCan(ctx, "ticket.write");
  const user = requireUser(ctx);
  const before = await loadEditable(ctx, id);
  if (patch.shared !== undefined && patch.shared !== (before.ownerId === null) && !can(ctx, "automation.manage")) throw new ForbiddenError("Geteilte Makros pflegen nur Administratoren.");
  await prisma.macro.update({
    where: { id },
    data: {
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
      ...(patch.position !== undefined ? { position: patch.position } : {}),
      ...(patch.actions !== undefined ? { actions: cleanActions(patch.actions) as Prisma.InputJsonValue } : {}),
      ...(patch.shared !== undefined ? { ownerId: patch.shared ? null : user.id } : {}),
    },
  });
  await audit(prisma, ctx, { action: "macro.update", entityType: "macro", entityId: id, metadata: { name: patch.name ?? before.name, changed: Object.keys(patch) } });
  return { id };
}

export async function deleteMacro(ctx: Ctx, id: string) {
  assertCan(ctx, "ticket.write");
  const macro = await loadEditable(ctx, id);
  await prisma.macro.delete({ where: { id } });
  await audit(prisma, ctx, { action: "macro.delete", entityType: "macro", entityId: id, metadata: { name: macro.name, shared: macro.ownerId === null } });
}

async function loadUsable(ctx: Ctx, macroId: string): Promise<{ id: string; name: string; actions: MacroActions }> {
  const user = requireUser(ctx);
  const macro = await prisma.macro.findFirst({ where: { id: macroId, isActive: true, OR: [{ ownerId: null }, { ownerId: user.id }] }, select: { id: true, name: true, actions: true } });
  if (!macro) throw new NotFoundError("Makro");
  const actions = macroActionsSchema.safeParse(macro.actions);
  if (!actions.success) throw new ValidationError(`Das Makro „${macro.name}“ ist ungültig und muss neu gespeichert werden.`);
  return { id: macro.id, name: macro.name, actions: actions.data };
}

/** Änderungssatz, wie ihn das Makro für dieses Ticket ergibt (nur echte Änderungen). */
type MacroPatchFields = { status?: TicketStatus; priority?: TicketPriority; categoryId?: string | null; tags?: string[]; assigneeId?: string | null };

function macroPatch(actions: MacroActions, ticket: { status: TicketStatus; priority: TicketPriority; categoryId: string | null; assigneeId: string | null; tags: string[] }, userId: string): MacroPatchFields {
  const patch: MacroPatchFields = {};
  if (actions.status && actions.status !== ticket.status) patch.status = actions.status;
  if (actions.priority && actions.priority !== ticket.priority) patch.priority = actions.priority;
  if (actions.setCategory && (actions.categoryId ?? null) !== ticket.categoryId) patch.categoryId = actions.categoryId ?? null;
  if (actions.addTags.length || actions.removeTags.length) {
    const tags = new Set(ticket.tags);
    actions.addTags.forEach((t) => tags.add(t));
    actions.removeTags.forEach((t) => tags.delete(t));
    const next = [...tags].sort();
    if (next.length > MAX_TICKET_TAGS) throw new ValidationError(`Ein Ticket kann höchstens ${MAX_TICKET_TAGS} Tags haben.`);
    if (JSON.stringify(next) !== JSON.stringify([...ticket.tags].sort())) patch.tags = next;
  }
  if (actions.assignee) {
    const target = actions.assignee.mode === "ME" ? userId : actions.assignee.mode === "USER" ? (actions.assignee.userId ?? null) : null;
    if (target !== ticket.assigneeId) patch.assigneeId = target;
  }
  return patch;
}

function describePatch(patch: MacroPatchFields, names: { category?: string | null; assignee?: string | null }): string[] {
  const parts: string[] = [];
  if (patch.status) parts.push(`Status „${STATUS_LABEL[patch.status]}“`);
  if (patch.priority) parts.push(`Priorität „${PRIORITY_LABEL[patch.priority]}“`);
  if (patch.categoryId !== undefined) parts.push(patch.categoryId ? `Kategorie „${names.category ?? "?"}“` : "Kategorie entfernt");
  if (patch.tags) parts.push("Tags geändert");
  if (patch.assigneeId !== undefined) parts.push(patch.assigneeId ? `zugewiesen an ${names.assignee ?? "?"}` : "Zuweisung entfernt");
  return parts;
}

export type MacroUndo = { status?: TicketStatus; priority?: TicketPriority; categoryId?: string | null; tags?: string[]; assigneeId?: string | null };

/**
 * Wendet ein Makro auf ein Ticket an. Liefert die Änderungen, einen Änderungssatz zum Rückgängigmachen (soweit möglich:
 * „Neu“ lässt sich nicht wiederherstellen) und den Text als Entwurf für den Editor – gesendet wird nichts.
 */
export async function applyMacro(ctx: Ctx, ticketRef: string, macroId: string, now = new Date(), options: { withText?: boolean } = {}) {
  assertCan(ctx, "ticket.write");
  const user = requireUser(ctx);
  const macro = await loadUsable(ctx, macroId);
  return inTransaction(prisma, async (tx) => {
    const ticket = await tx.ticket.findFirst({
      where: { AND: [/^\d{1,9}$/.test(ticketRef) ? { number: Number(ticketRef) } : { id: ticketRef }, orgScopeWhere(ctx)] },
      include: { tags: { select: { tag: { select: { name: true } } } }, contact: { select: { firstName: true, lastName: true } } },
    });
    if (!ticket) throw new NotFoundError("Ticket");
    assertNotInTrash(ticket);
    if (ticket.status === "CLOSED") throw new ConflictError(`Ticket #${ticket.number} ist geschlossen – Makros lassen sich nicht mehr anwenden.`);
    const before = { status: ticket.status, priority: ticket.priority, categoryId: ticket.categoryId, assigneeId: ticket.assigneeId, tags: ticket.tags.map((t) => t.tag.name).sort() };
    const patch = macroPatch(macro.actions, before, user.id);
    const auditMetadata = { source: "macro", macroId: macro.id, macroName: macro.name };

    const changed = Object.keys(patch).length ? (await updateTicket(ctx, ticket.id, patch, now, { db: tx, auditMetadata })).changed : [];
    // Ein Makro ohne Feldänderung (nur Text) hinterlässt trotzdem genau einen Eintrag – wer was wann angewendet hat.
    // In der Massenanwendung (ohne Text) bleibt ein Makro ohne Änderung ohne Eintrag – es ist nichts geschehen.
    if (changed.length === 0 && options.withText !== false) await audit(tx, ctx, { action: "macro.apply", entityType: "ticket", entityId: ticket.id, organizationId: ticket.organizationId, ticketId: ticket.id, metadata: { ...auditMetadata, changes: 0 } });

    const undo: MacroUndo = {};
    let undoComplete = true;
    for (const field of changed) {
      if (field === "status") {
        if (before.status === "NEW") undoComplete = false;
        else undo.status = before.status;
      } else if (field === "priority") undo.priority = before.priority;
      else if (field === "categoryId") undo.categoryId = before.categoryId;
      else if (field === "tags") undo.tags = before.tags;
      else if (field === "assigneeId") undo.assigneeId = before.assigneeId;
    }

    let draft: { kind: "PUBLIC_REPLY" | "INTERNAL_NOTE"; html: string } | null = null;
    if (macro.actions.text && options.withText !== false) {
      const template = macro.actions.text.templateId ? await tx.replyTemplate.findUnique({ where: { id: macro.actions.text.templateId }, select: { bodyHtml: true, isActive: true } }) : null;
      const source = template?.isActive ? template.bodyHtml : macro.actions.text.bodyHtml;
      const contactName = ticket.contact ? [ticket.contact.firstName, ticket.contact.lastName].filter(Boolean).join(" ") : null;
      const html = sanitizeRichText(renderPlaceholdersHtml(source, { ticketReference: ticketReference(ticket.number), ticketSubject: ticket.subject, contactName, agentName: user.name }));
      if (html.replace(/<[^>]*>/g, "").trim()) draft = { kind: macro.actions.text.kind, html };
    }

    const [category, assignee] = await Promise.all([
      patch.categoryId ? tx.category.findUnique({ where: { id: patch.categoryId }, select: { name: true } }) : null,
      patch.assigneeId ? tx.user.findUnique({ where: { id: patch.assigneeId }, select: { name: true } }) : null,
    ]);
    return {
      ticketId: ticket.id,
      ticketNumber: ticket.number,
      macro: { id: macro.id, name: macro.name },
      changed,
      summary: describePatch(patch, { category: category?.name, assignee: assignee?.name }),
      /** Änderungssatz für „Rückgängig“ (PATCH /tickets/:id) – null, wenn nichts geändert wurde. */
      undo: changed.length ? undo : null,
      /** false: Ein Teil lässt sich nicht zurücknehmen (ein „Neu“-Ticket bleibt geöffnet). */
      undoComplete,
      draft,
    };
  });
}
export type MacroApplyResult = Awaited<ReturnType<typeof applyMacro>>;

/** Massenanwendung in der Ticketliste: nur Feldänderungen – Texte gehören in den Editor eines einzelnen Tickets. */
export async function bulkApplyMacro(ctx: Ctx, input: { macroId: string; ticketIds: string[] }, now = new Date()) {
  assertCan(ctx, "ticket.write");
  const macro = await loadUsable(ctx, input.macroId);
  const updated: string[] = [];
  const skipped: { id: string; reason: string }[] = [];
  for (const ticketId of [...new Set(input.ticketIds)]) {
    try {
      await applyMacro(ctx, ticketId, macro.id, now, { withText: false });
      updated.push(ticketId);
    } catch (err) {
      if (err instanceof ConflictError || err instanceof ValidationError || err instanceof NotFoundError) skipped.push({ id: ticketId, reason: err.message });
      else throw err;
    }
  }
  return { updated: updated.length, skipped, textSkipped: Boolean(macro.actions.text) };
}
