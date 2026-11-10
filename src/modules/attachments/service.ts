import { createHash, randomUUID } from "node:crypto";
import { fileTypeFromBuffer } from "file-type";
import type { Ctx } from "@/lib/context";
import { prisma, type Db } from "@/lib/db";
import { env } from "@/lib/env";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { audit } from "@/modules/audit/audit";
import { assertCan, orgScopeWhere, requireUser } from "@/modules/auth/permissions";
import { assertNotInTrash } from "@/modules/tickets/trash";
import { OPEN_SCHEDULED_STATUSES } from "@/modules/tickets/scheduled-list";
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

/**
 * Dateien, die das Kundenportal nicht annimmt: ausführbare Programme, Skripte, Verknüpfungen und Installationspakete –
 * nach Endung und nach dem aus dem Inhalt erkannten Typ (eine umbenannte .exe bleibt eine .exe). Solche Dateien würden
 * sonst von einem Mitarbeiter heruntergeladen und womöglich geöffnet. Protokolle, Bilder, Office-Dateien, PDF und
 * Archive bleiben erlaubt.
 */
const BLOCKED_UPLOAD_EXTENSIONS = new Set([
  "exe", "dll", "com", "scr", "pif", "cpl", "msi", "msp", "msix", "appx", "bat", "cmd", "ps1", "psm1", "psd1", "vbs", "vbe", "js", "jse", "mjs", "wsf", "wsh", "hta",
  "jar", "lnk", "url", "reg", "inf", "sys", "drv", "gadget", "application", "appref-ms", "scf", "sh", "apk", "app", "dmg", "pkg", "deb", "rpm", "iso", "img", "vhd", "vhdx",
]);
const BLOCKED_UPLOAD_MIME_TYPES = new Set([
  "application/x-msdownload",
  "application/x-dosexec",
  "application/vnd.microsoft.portable-executable",
  "application/x-elf",
  "application/x-mach-binary",
  "application/x-msi",
  "application/x-ms-shortcut",
  "application/java-archive",
  "application/vnd.android.package-archive",
  "application/x-apple-diskimage",
  "application/x-iso9660-image",
  "application/x-sh",
]);

/** Grund, aus dem eine Datei im Kundenportal abgelehnt wird – oder null. */
export function blockedUploadReason(fileName: string, mimeType: string): string | null {
  const name = sanitizeFileName(fileName);
  // Maßgeblich ist die letzte Endung („rechnung.pdf.exe“) – „angebot.firma.com.pdf“ bleibt erlaubt. Eine umbenannte
  // .exe („setup.txt“) fällt über den Inhalt auf.
  const last = name.includes(".") ? name.toLowerCase().split(".").pop()!.trim() : "";
  const blocked = BLOCKED_UPLOAD_EXTENSIONS.has(last) ? last : null;
  if (blocked) return `Dateien vom Typ „.${blocked}“ (Programme, Skripte, Verknüpfungen) können aus Sicherheitsgründen nicht hochgeladen werden: „${name.slice(0, 100)}“.`;
  if (BLOCKED_UPLOAD_MIME_TYPES.has(mimeType)) return `Die Datei „${name.slice(0, 100)}“ ist ein ausführbares Programm und kann aus Sicherheitsgründen nicht hochgeladen werden.`;
  return null;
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
    select: { id: true, number: true, organizationId: true, createdById: true, deletedAt: true },
  });
  if (!ticket) throw new NotFoundError("Ticket");
  assertNotInTrash(ticket);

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

/** Datei, die bereits in der Dateiablage liegt, aber noch keiner Nachricht zugeordnet ist (E-Mail-Eingang). */
export type StoredFile = { id: string; fileName: string; mimeType: string; sizeBytes: number; sha256: string; storageKey: string };

/**
 * Legt eine Datei aus einer eingegangenen E-Mail in der Dateiablage ab – mit denselben Regeln wie ein Upload:
 * Typ aus dem Inhalt (nicht aus der Angabe des Absenders), bereinigter Dateiname, zufälliger Speicherschlüssel.
 * Die Datenbankzeile entsteht erst mit `attachStoredFiles` in der Transaktion der Nachricht.
 */
export async function storeInboundFile(input: { organizationId: string; ticketId: string | null; fileName: string; data: Buffer; folder?: "mail" | "portal" }): Promise<StoredFile> {
  const storageKey = `${input.organizationId}/${input.ticketId ?? input.folder ?? "mail"}/${randomUUID()}`;
  await storage().put(storageKey, input.data);
  return {
    id: randomUUID(),
    fileName: sanitizeFileName(input.fileName),
    mimeType: await detectMimeType(input.data),
    sizeBytes: input.data.length,
    sha256: createHash("sha256").update(input.data).digest("hex"),
    storageKey,
  };
}

/** Ordnet abgelegte Dateien einer Nachricht zu (ohne hochladenden Benutzer – sie stammen aus einer E-Mail). */
export async function attachStoredFiles(db: Db, target: { organizationId: string; ticketId: string; commentId: string }, files: StoredFile[]): Promise<void> {
  if (files.length === 0) return;
  await db.attachment.createMany({ data: files.map((f) => ({ ...f, ...target, uploadedById: null })) });
}

/** Entfernt abgelegte Dateien wieder, wenn die zugehörige Nachricht nicht gespeichert werden konnte. */
export async function discardStoredFiles(files: StoredFile[]): Promise<void> {
  for (const file of files) {
    await storage().delete(file.storageKey).catch((err) => logger.warn({ err, storageKey: file.storageKey }, "Datei konnte nicht gelöscht werden"));
  }
}

/** Liest den Inhalt eines gespeicherten Anhangs (für den E-Mail-Versand). */
export async function readAttachmentData(storageKey: string): Promise<Buffer> {
  return Buffer.from(await new Response(await storage().stream(storageKey)).arrayBuffer());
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
  // Anhänge geplanter Antworten („Später senden“) bleiben bis zum Senden – auch kurz nach „Bearbeiten“ (dann liegen sie im Editor).
  const reserved = await prisma.scheduledReply.findMany({
    where: { OR: [{ status: { in: OPEN_SCHEDULED_STATUSES } }, { status: "CANCELED", updatedAt: { gt: cutoff } }], attachmentIds: { isEmpty: false } },
    select: { attachmentIds: true },
  });
  const keep = reserved.flatMap((r) => r.attachmentIds);
  const orphans = await prisma.attachment.findMany({ where: { commentId: null, createdAt: { lt: cutoff }, ...(keep.length ? { id: { notIn: keep } } : {}) }, take: 500 });
  for (const orphan of orphans) {
    await prisma.attachment.delete({ where: { id: orphan.id } });
    await storage().delete(orphan.storageKey).catch((err) => logger.warn({ err, storageKey: orphan.storageKey }, "Datei konnte nicht gelöscht werden"));
  }
  return orphans.length;
}
