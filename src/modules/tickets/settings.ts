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
