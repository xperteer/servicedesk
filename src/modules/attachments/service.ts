import { createHash, randomUUID } from "node:crypto";
import { fileTypeFromBuffer } from "file-type";
import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { audit } from "@/modules/audit/audit";
import { assertCan, orgScopeWhere, requireUser } from "@/modules/auth/permissions";
import { storage } from "./storage";

/** Nur diese Typen dürfen im Browser direkt angezeigt werden; alles andere wird als Download ausgeliefert. */
export const INLINE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

const DIRECT_ATTACH_WINDOW_MS = 15 * 60 * 1000;

export function sanitizeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const cleaned = base
    // Steuerzeichen, in Dateinamen problematische Zeichen sowie Unicode-Richtungszeichen
    // (mit denen sich z. B. „…gpj.exe“ als „…exe.jpg“ tarnen ließe).
    .replace(/[\u0000-\u001f\u007f<>:"|?*\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "");
  return (cleaned || "datei").slice(0, 200);
}

/** Ermittelt den MIME-Typ aus dem Inhalt – der vom Browser gemeldete Typ wird ignoriert. */
export async function detectMimeType(data: Buffer): Promise<string> {
  const detected = await fileTypeFromBuffer(data);
  if (detected) return detected.mime;
  const sample = data.subarray(0, 8192);
  return sample.includes(0) ? "application/octet-stream" : "text/plain";
}

export async function uploadAttachment(ctx: Ctx, input: { ticketRef: string; commentId?: string | null; fileName: string; data: Buffer }) {
  assertCan(ctx, "ticket.write");
  const user = requireUser(ctx);
  const maxBytes = env().MAX_UPLOAD_MB * 1024 * 1024;
  if (input.data.length === 0) throw new ValidationError("Die Datei ist leer.");
  if (input.data.length > maxBytes) throw new ValidationError(`Die Datei ist größer als ${env().MAX_UPLOAD_MB} MB.`);

  const ticket = await prisma.ticket.findFirst({
    where: { AND: [/^\d{1,9}$/.test(input.ticketRef) ? { number: Number(input.ticketRef) } : { id: input.ticketRef }, orgScopeWhere(ctx)] },
    select: { id: true, organizationId: true, createdById: true },
  });
  if (!ticket) throw new NotFoundError("Ticket");

  let commentId: string | null = null;
  if (input.commentId) {
    // Direktes Anhängen an eine bestehende Nachricht: nur kurz nach deren Erstellung und nur an die eigene Nachricht –
    // oder, beim Anlegen eines Tickets, an dessen erste Nachricht (die als Nachricht des Kunden gespeichert sein kann).
    const comment = await prisma.comment.findFirst({ where: { id: input.commentId, ticketId: ticket.id } });
    if (!comment) throw new NotFoundError("Nachricht");
    const first = await prisma.comment.findFirst({ where: { ticketId: ticket.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true } });
    const own = comment.authorUserId === user.id || (ticket.createdById === user.id && first?.id === comment.id);
    if (!own || Date.now() - comment.createdAt.getTime() > DIRECT_ATTACH_WINDOW_MS) {
      throw new ForbiddenError("An diese Nachricht können keine Anhänge mehr hinzugefügt werden.");
    }
    commentId = comment.id;
  }

  const mimeType = await detectMimeType(input.data);
  const storageKey = `${ticket.organizationId}/${ticket.id}/${randomUUID()}`;
  await storage().put(storageKey, input.data);
  try {
    const attachment = await prisma.attachment.create({
      data: {
        organizationId: ticket.organizationId,
        ticketId: ticket.id,
        commentId,
        uploadedById: user.id,
        fileName: sanitizeFileName(input.fileName),
        mimeType,
        sizeBytes: input.data.length,
        sha256: createHash("sha256").update(input.data).digest("hex"),
        storageKey,
      },
    });
    await audit(prisma, ctx, {
      action: "attachment.upload",
      entityType: "attachment",
      entityId: attachment.id,
      organizationId: ticket.organizationId,
      ticketId: ticket.id,
      metadata: { fileName: attachment.fileName, mimeType, sizeBytes: attachment.sizeBytes },
    });
    return { id: attachment.id, fileName: attachment.fileName, mimeType, sizeBytes: attachment.sizeBytes };
  } catch (err) {
    await storage().delete(storageKey).catch(() => undefined);
    throw err;
  }
}

export async function getAttachmentFile(ctx: Ctx, id: string) {
  assertCan(ctx, "ticket.read");
  const attachment = await prisma.attachment.findFirst({ where: { id, ...orgScopeWhere(ctx) } });
  if (!attachment) throw new NotFoundError("Anhang");
  return { attachment, stream: await storage().stream(attachment.storageKey) };
}

/** Entfernt einen eigenen, noch keiner Nachricht zugeordneten Upload. */
export async function deletePendingAttachment(ctx: Ctx, id: string) {
  const user = requireUser(ctx);
  const attachment = await prisma.attachment.findFirst({ where: { id, uploadedById: user.id, commentId: null, ...orgScopeWhere(ctx) } });
  if (!attachment) throw new NotFoundError("Anhang");
  await prisma.attachment.delete({ where: { id: attachment.id } });
  await storage().delete(attachment.storageKey);
  await audit(prisma, ctx, {
    action: "attachment.delete",
    entityType: "attachment",
    entityId: attachment.id,
    organizationId: attachment.organizationId,
    ticketId: attachment.ticketId,
    metadata: { fileName: attachment.fileName },
  });
}

/** Hintergrundjob: Uploads löschen, die nie einer Nachricht zugeordnet wurden. */
export async function cleanupOrphanAttachments(olderThanHours = 24, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - olderThanHours * 3_600_000);
  const orphans = await prisma.attachment.findMany({ where: { commentId: null, createdAt: { lt: cutoff } }, take: 500 });
  for (const orphan of orphans) {
    await prisma.attachment.delete({ where: { id: orphan.id } });
    await storage().delete(orphan.storageKey).catch((err) => logger.warn({ err, storageKey: orphan.storageKey }, "Datei konnte nicht gelöscht werden"));
  }
  return orphans.length;
}
