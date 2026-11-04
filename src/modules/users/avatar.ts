import { randomUUID, createHash } from "node:crypto";
import type { Ctx } from "@/lib/context";
import { prisma, type Db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { storage } from "@/modules/attachments/storage";
import { audit } from "@/modules/audit/audit";
import { acceptableLogo, MAX_LOGO_BYTES, sniffImage } from "@/modules/logos/image";

/**
 * Profilbild eines Benutzers. Die Datei liegt in der Anhang-Ablage; Format und Abmessungen werden am Inhalt geprüft
 * (wie bei Kundenlogos), SVG wird abgelehnt. Sichtbar ist das Bild für Mitarbeiter im Ticket und – über einen eigenen
 * Endpunkt – im Kundenportal, nur bei Antworten dieses Mitarbeiters.
 */

export const MAX_AVATAR_BYTES = MAX_LOGO_BYTES;
const AVATAR_KEY_PREFIX = "avatars";

export function avatarUrlOf(user: { id: string; avatarSha256: string | null }, base = "/api/v1/users"): string | null {
  return user.avatarSha256 ? `${base}/${user.id}/avatar?v=${user.avatarSha256.slice(0, 16)}` : null;
}

export const avatarSelect = { avatarStorageKey: true, avatarSha256: true } as const;

export async function uploadAvatar(ctx: Ctx, userId: string, data: Buffer, now = new Date()): Promise<{ sha256: string }> {
  if (data.length > MAX_AVATAR_BYTES) throw new ValidationError(`Das Profilbild darf höchstens ${MAX_AVATAR_BYTES / 1024} KB groß sein.`);
  const image = sniffImage(data);
  if (!image || !acceptableLogo(image)) throw new ValidationError("Erlaubt sind PNG, JPEG, GIF oder WebP (quadratisch empfohlen).");
  const sha256 = createHash("sha256").update(data).digest("hex");
  const storageKey = `${AVATAR_KEY_PREFIX}/${userId}/${randomUUID()}`;
  await storage().put(storageKey, data);

  let previous: string | null = null;
  try {
    await prisma.$transaction(async (tx) => {
      const before = await tx.user.findUnique({ where: { id: userId }, select: { avatarStorageKey: true } });
      if (!before) throw new NotFoundError("Benutzer");
      previous = before.avatarStorageKey;
      await tx.user.update({ where: { id: userId }, data: { avatarStorageKey: storageKey, avatarMimeType: image.mime, avatarSha256: sha256, avatarUpdatedAt: now } });
      await audit(tx, ctx, { action: "user.avatar_update", entityType: "user", entityId: userId, metadata: { mimeType: image.mime, sizeBytes: data.length } });
    });
  } catch (err) {
    await storage().delete(storageKey).catch(() => undefined);
    throw err;
  }
  if (previous) await storage().delete(previous).catch((err) => logger.warn({ err, storageKey: previous }, "Profilbild konnte nicht gelöscht werden"));
  return { sha256 };
}

export async function removeAvatar(ctx: Ctx, userId: string): Promise<void> {
  let previous: string | null = null;
  await prisma.$transaction(async (tx) => {
    const before = await tx.user.findUnique({ where: { id: userId }, select: { avatarStorageKey: true } });
    if (!before) throw new NotFoundError("Benutzer");
    previous = before.avatarStorageKey;
    await tx.user.update({ where: { id: userId }, data: { avatarStorageKey: null, avatarMimeType: null, avatarSha256: null, avatarUpdatedAt: null } });
    await audit(tx, ctx, { action: "user.avatar_remove", entityType: "user", entityId: userId, metadata: { hadAvatar: previous !== null } });
  });
  if (previous) await storage().delete(previous).catch((err) => logger.warn({ err, storageKey: previous }, "Profilbild konnte nicht gelöscht werden"));
}

/** Profilbild für die Auslieferung; ohne Bild ein NotFoundError. */
export async function avatarFile(userId: string, db: Db = prisma) {
  const user = await db.user.findUnique({ where: { id: userId }, select: { avatarStorageKey: true, avatarMimeType: true, avatarSha256: true } });
  if (!user?.avatarStorageKey || !user.avatarMimeType || !user.avatarSha256) throw new NotFoundError("Profilbild");
  return { mimeType: user.avatarMimeType, sha256: user.avatarSha256, stream: await storage().stream(user.avatarStorageKey) };
}

/**
 * Für das Kundenportal: das Profilbild eines Mitarbeiters nur, wenn dieser dem Kunden bereits öffentlich geantwortet hat
 * (Nachricht in einem Ticket dieses Kunden). Sonst nicht sichtbar.
 */
export async function portalAvatarFile(organizationId: string, userId: string) {
  const answered = await prisma.comment.findFirst({ where: { organizationId, authorUserId: userId, visibility: "PUBLIC" }, select: { id: true } });
  if (!answered) throw new NotFoundError("Profilbild");
  return avatarFile(userId);
}

