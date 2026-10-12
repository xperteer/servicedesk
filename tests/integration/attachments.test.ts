import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { cleanupOrphanAttachments, deletePendingAttachment, getAttachmentFile, sanitizeFileName, uploadAttachment } from "@/modules/attachments/service";
import { LocalFileStorage, storage } from "@/modules/attachments/storage";
import { createCommentSchema, createTicketSchema } from "@/modules/tickets/schemas";
import { addComment, createTicket, getTimeline } from "@/modules/tickets/service";
import { html, seedFixtures, type Fixtures } from "./helpers";

// Kleinstes gültiges PNG (1×1 Pixel)
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

let f: Fixtures;
let ticket: { id: string; number: number; firstCommentId: string };

async function read(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  return Buffer.from(await new Response(stream).arrayBuffer());
}

beforeEach(async () => {
  f = await seedFixtures();
  ticket = await createTicket(f.agentCtx, createTicketSchema.parse({ subject: "Logdatei prüfen", descriptionHtml: html("Siehe Anhang"), organizationId: f.orgA.id }));
});

describe("Anhänge", () => {
  it("speichert Dateien, erkennt den Typ aus dem Inhalt und bereinigt den Dateinamen", async () => {
    const upload = await uploadAttachment(f.agentCtx, { ticketRef: ticket.id, fileName: "../../etc/Rechnung<script>.exe", data: PNG });
    expect(upload.mimeType).toBe("image/png"); // nicht aus der Endung abgeleitet
    expect(upload.fileName).toBe("Rechnungscript.exe");
    const { attachment, stream } = await getAttachmentFile(f.agentCtx, upload.id);
    expect(attachment.storageKey.startsWith(`${f.orgA.id}/${ticket.id}/`)).toBe(true);
    expect(attachment.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect((await read(stream)).equals(PNG)).toBe(true);

    const text = await uploadAttachment(f.agentCtx, { ticketRef: ticket.id, fileName: "b1if.log", data: Buffer.from("2026-10-12 ERROR Deadlock detected") });
    expect(text.mimeType).toBe("text/plain");
    const binary = await uploadAttachment(f.agentCtx, { ticketRef: ticket.id, fileName: "dump.bin", data: Buffer.from([0, 1, 2, 3, 0, 255]) });
    expect(binary.mimeType).toBe("application/octet-stream");
  });

  it("lehnt leere Dateien ab", async () => {
    await expect(uploadAttachment(f.agentCtx, { ticketRef: ticket.id, fileName: "leer.txt", data: Buffer.alloc(0) })).rejects.toBeInstanceOf(ValidationError);
  });

  it("ordnet eigene Uploads einer Nachricht zu; fremde Uploads lassen sich nicht anhängen", async () => {
    const mine = await uploadAttachment(f.agentCtx, { ticketRef: ticket.id, fileName: "screenshot.png", data: PNG });
    const foreign = await uploadAttachment(f.adminCtx, { ticketRef: ticket.id, fileName: "admin.png", data: PNG });

    await expect(
      addComment(f.agentCtx, ticket.id, createCommentSchema.parse({ kind: "INTERNAL_NOTE", bodyHtml: html("mit fremdem Anhang"), attachmentIds: [foreign.id] })),
    ).rejects.toBeInstanceOf(ValidationError);

    await addComment(f.agentCtx, ticket.id, createCommentSchema.parse({ kind: "PUBLIC_REPLY", bodyHtml: html("Screenshot anbei"), attachmentIds: [mine.id] }));
    const { comments } = await getTimeline(f.agentCtx, ticket.id);
    expect(comments.at(-1)!.attachments.map((a) => a.id)).toEqual([mine.id]);
    // Bereits zugeordnete Anhänge können nicht erneut verwendet oder gelöscht werden.
    await expect(deletePendingAttachment(f.agentCtx, mine.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("erlaubt direktes Anhängen nur an die eigene, frische Nachricht", async () => {
    const direct = await uploadAttachment(f.agentCtx, { ticketRef: ticket.id, commentId: ticket.firstCommentId, fileName: "a.png", data: PNG });
    const { comments } = await getTimeline(f.agentCtx, ticket.id);
    expect(comments[0]!.attachments.map((a) => a.id)).toEqual([direct.id]);

    await expect(uploadAttachment(f.adminCtx, { ticketRef: ticket.id, commentId: ticket.firstCommentId, fileName: "b.png", data: PNG })).rejects.toBeInstanceOf(ForbiddenError);
    await prisma.comment.update({ where: { id: ticket.firstCommentId }, data: { createdAt: new Date(Date.now() - 3_600_000) } });
    await expect(uploadAttachment(f.agentCtx, { ticketRef: ticket.id, commentId: ticket.firstCommentId, fileName: "c.png", data: PNG })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("räumt nie zugeordnete Uploads auf", async () => {
    const orphan = await uploadAttachment(f.agentCtx, { ticketRef: ticket.id, fileName: "vergessen.png", data: PNG });
    const { attachment } = await getAttachmentFile(f.agentCtx, orphan.id);
    expect(await cleanupOrphanAttachments(24)).toBe(0); // noch zu jung
    expect(await cleanupOrphanAttachments(24, new Date(Date.now() + 25 * 3_600_000))).toBe(1);
    expect(await storage().exists(attachment.storageKey)).toBe(false);
    await expect(getAttachmentFile(f.agentCtx, orphan.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("die Dateiablage akzeptiert keine Schlüssel außerhalb des Basisverzeichnisses", async () => {
    const local = new LocalFileStorage(process.env.STORAGE_DIR!);
    await expect(local.put("../ausbruch", Buffer.from("x"))).rejects.toThrow(/Ungültiger/);
    await expect(local.stream("a/../../etc/passwd")).rejects.toThrow(/Ungültiger/);
    expect(sanitizeFileName("C:\\Users\\x\\..\\.htaccess")).toBe("htaccess");
    expect(sanitizeFileName("\u0000\u001f")).toBe("datei");
  });
});
