import { z } from "zod";
import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { audit } from "@/modules/audit/audit";
import { assertCan } from "@/modules/auth/permissions";

/** Einstellungen für Tickets in der Verwaltung (Regeln): wann gelöste Tickets endgültig geschlossen werden. */

export const ticketSettingsSchema = z.object({
  /** 0 = nie automatisch schließen. */
  autoCloseSolvedAfterDays: z.number().int().min(0).max(365),
});

/** Wirksame Frist: Einstellung in der Verwaltung, sonst die Vorgabe der Server-Konfiguration. */
export async function autoCloseSolvedDays(): Promise<number> {
  const row = await prisma.ticketSettings.findUnique({ where: { id: "default" }, select: { autoCloseSolvedAfterDays: true } });
  return row?.autoCloseSolvedAfterDays ?? env().AUTO_CLOSE_SOLVED_AFTER_DAYS;
}

export async function getTicketSettings(ctx: Ctx) {
  assertCan(ctx, "automation.manage");
  const row = await prisma.ticketSettings.findUnique({ where: { id: "default" } });
  return { autoCloseSolvedAfterDays: row?.autoCloseSolvedAfterDays ?? env().AUTO_CLOSE_SOLVED_AFTER_DAYS, fromServerDefault: row?.autoCloseSolvedAfterDays == null };
}

export async function updateTicketSettings(ctx: Ctx, input: z.output<typeof ticketSettingsSchema>) {
  assertCan(ctx, "automation.manage");
  const before = await getTicketSettings(ctx);
  await prisma.$transaction(async (tx) => {
    await tx.ticketSettings.upsert({ where: { id: "default" }, create: { id: "default", autoCloseSolvedAfterDays: input.autoCloseSolvedAfterDays }, update: { autoCloseSolvedAfterDays: input.autoCloseSolvedAfterDays } });
    await audit(tx, ctx, { action: "ticket.settings_update", entityType: "ticket_settings", entityId: "default", changes: { autoCloseSolvedAfterDays: { from: before.autoCloseSolvedAfterDays, to: input.autoCloseSolvedAfterDays } } });
  });
  return getTicketSettings(ctx);
}

// ───────────────────────────── Anrede in Antworten ─────────────────────────────

export const replyGreetingSchema = z.object({ enabled: z.boolean() });

/** Verwaltung → E-Mail → „Anrede in Antworten“: Antwortfenster mit „Guten Tag Frau …,“ vorbelegen. */
export async function getReplyGreeting(ctx: Ctx): Promise<{ enabled: boolean }> {
  assertCan(ctx, "mail.manage");
  const row: { replyGreeting: boolean } | null = await prisma.ticketSettings.findUnique({ where: { id: "default" }, select: { replyGreeting: true } });
  return { enabled: row?.replyGreeting ?? true };
}

export async function updateReplyGreeting(ctx: Ctx, input: z.output<typeof replyGreetingSchema>): Promise<{ enabled: boolean }> {
  assertCan(ctx, "mail.manage");
  const before = await getReplyGreeting(ctx);
  await prisma.$transaction(async (tx) => {
    await tx.ticketSettings.upsert({ where: { id: "default" }, create: { id: "default", replyGreeting: input.enabled }, update: { replyGreeting: input.enabled } });
    await audit(tx, ctx, { action: "ticket.settings_update", entityType: "ticket_settings", entityId: "default", changes: { replyGreeting: { from: before.enabled, to: input.enabled } } });
  });
  return { enabled: input.enabled };
}
