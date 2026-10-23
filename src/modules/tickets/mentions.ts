import type { Prisma } from "@/generated/prisma/client";
import type { Ctx } from "@/lib/context";
import { prisma, type Db } from "@/lib/db";
import { NotFoundError } from "@/lib/errors";
import { htmlToText, mentionedUserIds } from "@/lib/html";
import { assertCan, orgScopeWhere, requireUser } from "@/modules/auth/permissions";
import { notify } from "@/modules/notifications/service";

/**
 * @Erwähnungen in internen Notizen: Wer erwähnt werden kann (aktive Mitarbeiter mit Zugriff auf den Kunden des Tickets),
 * und die Benachrichtigung „… hat Sie erwähnt“. Erwähnungen gibt es nur in internen Notizen – öffentliche Antworten,
 * Weiterleitungen und E-Mails behalten nur den Text (sanitizeRichText).
 */

const accessWhere = (organizationId: string): Prisma.UserWhereInput => ({
  isActive: true,
  OR: [{ role: "ADMIN" }, { restrictedToOrganizations: false }, { organizationAccess: { some: { organizationId } } }],
});

/** Mitarbeiter, die in einer Notiz zu diesem Ticket erwähnt werden können (für die Auswahl im Editor). */
export async function listMentionable(ctx: Ctx, ref: string) {
  assertCan(ctx, "ticket.read");
  const ticket = await prisma.ticket.findFirst({ where: { AND: [/^\d{1,9}$/.test(ref) ? { number: Number(ref) } : { id: ref }, orgScopeWhere(ctx)] }, select: { organizationId: true } });
  if (!ticket) throw new NotFoundError("Ticket");
  const me = requireUser(ctx);
  const users = await prisma.user.findMany({ where: accessWhere(ticket.organizationId), orderBy: { name: "asc" }, select: { id: true, name: true, email: true } });
  return users.map((u) => ({ ...u, me: u.id === me.id }));
}
export type MentionableUser = Awaited<ReturnType<typeof listMentionable>>[number];

/**
 * Benachrichtigt die in einer internen Notiz erwähnten Mitarbeiter – nur, wer das Ticket sehen darf (aktiv, Zugriff auf
 * den Kunden); sich selbst erwähnt man ohne Benachrichtigung. In der Transaktion der Notiz.
 */
export async function notifyMentions(
  db: Db,
  input: { ticket: { id: string; organizationId: string }; commentId: string; bodyHtml: string; author: { id: string; name: string } },
): Promise<string[]> {
  const ids = mentionedUserIds(input.bodyHtml).filter((id) => id !== input.author.id);
  if (ids.length === 0) return [];
  const allowed = await db.user.findMany({ where: { AND: [{ id: { in: ids } }, accessWhere(input.ticket.organizationId)] }, select: { id: true } });
  const excerpt = htmlToText(input.bodyHtml).replace(/\s+/g, " ").slice(0, 200);
  const notified: string[] = [];
  for (const user of allowed) {
    const created = await notify(db, { userId: user.id, type: "MENTION", title: `${input.author.name} hat Sie in einer Notiz erwähnt`, body: excerpt, ticketId: input.ticket.id, dedupeKey: `mention:${input.commentId}:${user.id}` });
    if (created) notified.push(user.id);
  }
  return notified;
}
