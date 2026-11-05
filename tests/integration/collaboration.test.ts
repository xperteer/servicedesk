import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { AppError, ConflictError, ForbiddenError } from "@/lib/errors";
import { disconnectRedis } from "@/lib/redis";
import { cleanupOrphanAttachments, uploadAttachment } from "@/modules/attachments/service";
import { getPresence, heartbeat, leave, PRESENCE_TTL_MS } from "@/modules/presence/service";
import { cancelScheduledReply, processScheduledReplies, scheduleReply, sendScheduledReplyNow } from "@/modules/tickets/scheduled";
import { createCommentSchema, scheduleReplySchema } from "@/modules/tickets/schemas";
import { addComment, createTicket, getTicket, getTimeline, updateTicket } from "@/modules/tickets/service";
import { GET as presenceGet, POST as presencePost } from "@/app/api/v1/tickets/[id]/presence/route";
import { POST as scheduleRoute } from "@/app/api/v1/tickets/[id]/scheduled-replies/route";
import type { FakeGraph } from "../support/fake-graph";
import { callRoute } from "./api-helpers";
import { html, seedFixtures, type Fixtures } from "./helpers";
import { createMailbox, PNG, startFakeGraph, stopFakeGraph, ticketInput } from "./mail-helpers";

let f: Fixtures;
let graph: FakeGraph;

beforeAll(async () => {
  graph = await startFakeGraph();
});
afterAll(async () => {
  await stopFakeGraph(graph);
  await disconnectRedis();
});
beforeEach(async () => {
  f = await seedFixtures();
  await createMailbox(graph);
});

const reply = (text: string, extra: object = {}) => createCommentSchema.parse({ kind: "PUBLIC_REPLY", bodyHtml: html(text), ...extra });

describe("Anwesenheit im Ticket", () => {
  it("zeigt andere Betrachter und wer schreibt – ohne sich selbst, mit Ablauf nach 40 s, nichts in der Datenbank", async () => {
    const ticket = await createTicket(f.agentCtx, ticketInput(f));
    const t0 = Date.now();
    await heartbeat(f.adminCtx, String(ticket.number), { typing: null }, t0);
    const view = await heartbeat(f.agentCtx, ticket.id, { typing: "reply" }, t0 + 1000);
    expect(view).toEqual({ available: true, stamp: expect.any(String), others: [expect.objectContaining({ userId: f.admin.id, name: "Ada Admin", typing: null })] });
    const forAdmin = await getPresence(f.adminCtx, ticket.id, t0 + 2000);
    expect(forAdmin.others).toEqual([expect.objectContaining({ userId: f.agent.id, name: "Ben Agent", typing: "reply" })]);
    // Ohne Herzschlag gilt der Kollege nach 40 s als gegangen.
    expect((await getPresence(f.adminCtx, ticket.id, t0 + 1000 + PRESENCE_TTL_MS + 1)).others).toEqual([]);
    await heartbeat(f.agentCtx, ticket.id, { typing: null }, t0 + 3000);
    await leave(f.agentCtx, ticket.id);
    expect((await getPresence(f.adminCtx, ticket.id, t0 + 4000)).others).toEqual([]);
    // Anwesenheit ist keine Arbeitszeit und kein Vorgang: keine Zeitbuchung, kein Timer, kein Audit-Eintrag.
    expect(await prisma.timeEntry.count()).toBe(0);
    expect(await prisma.timer.count()).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: { startsWith: "presence" } } })).toBe(0);
  });

  it("API: nur für Tickets im Kundenumfang; ohne Redis „nicht verfügbar“ statt Fehler", async () => {
    const ticket = await createTicket(f.adminCtx, ticketInput(f, { organizationId: f.orgB.id, contactId: f.contactB.id }));
    expect((await callRoute(presencePost, f.restricted, { method: "POST", body: { typing: null }, params: { id: ticket.id } })).status).toBe(404);
    expect((await callRoute(presencePost, f.agent, { method: "POST", body: { typing: "schreibt" }, params: { id: ticket.id } })).status).toBe(400);
    const ok = await callRoute(presenceGet, f.agent, { params: { id: String(ticket.number) } });
    expect(ok.json).toEqual({ available: true, stamp: expect.any(String), others: [] });

    const previous = process.env.REDIS_URL;
    try {
      await disconnectRedis();
      process.env.REDIS_URL = "redis://127.0.0.1:1";
      resetEnvCache();
      const down = await callRoute(presencePost, f.agent, { method: "POST", body: { typing: "reply" }, params: { id: ticket.id } });
      expect(down.status).toBe(200);
      expect(down.json).toEqual({ available: false, stamp: expect.any(String), others: [] });
    } finally {
      await disconnectRedis();
      process.env.REDIS_URL = previous;
      resetEnvCache();
    }
  });
});

describe("Kollisionserkennung beim Antworten", () => {
  it("meldet eine öffentliche Antwort eines Kollegen seit Beginn des Entwurfs – „trotzdem senden“ geht", async () => {
    const ticket = await createTicket(f.agentCtx, ticketInput(f));
    const started = new Date(Date.now() - 60_000).toISOString();
    await addComment(f.adminCtx, ticket.id, reply("Wir kümmern uns."));
    const err = await addComment(f.agentCtx, ticket.id, reply("Ich schaue es mir an.", { composeStartedAt: started })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ code: "reply_collision", status: 409, message: "Neue Antwort von Ada Admin seit Sie begonnen haben – trotzdem senden?", details: { authorName: "Ada Admin" } });
    await expect(addComment(f.agentCtx, ticket.id, reply("Ich schaue es mir an.", { composeStartedAt: started, confirmCollision: true }))).resolves.toMatchObject({ visibility: "PUBLIC" });
    // Eigene Antworten und interne Notizen sind keine Kollision.
    const later = new Date().toISOString();
    await addComment(f.adminCtx, ticket.id, createCommentSchema.parse({ kind: "INTERNAL_NOTE", bodyHtml: html("intern") }));
    await addComment(f.agentCtx, ticket.id, reply("Noch etwas"));
    await expect(addComment(f.agentCtx, ticket.id, reply("Nachtrag", { composeStartedAt: later }))).resolves.toBeTruthy();
  });
});

describe("Später senden", () => {
  it("bleibt bis zum Zeitpunkt unsichtbar für den Kunden und zählt erst beim Senden als erste Reaktion", async () => {
    const created = new Date("2026-10-26T08:00:00Z"); // Mo 09:00
    const ticket = await createTicket(f.agentCtx, ticketInput(f), created);
    const upload = await uploadAttachment(f.agentCtx, { ticketRef: ticket.id, fileName: "anleitung.png", data: PNG });
    const now = new Date("2026-10-26T09:00:00Z");
    const sendAt = new Date("2026-10-27T07:00:00Z");
    const planned = await scheduleReply(f.agentCtx, ticket.id, scheduleReplySchema.parse({ bodyHtml: html("Guten Morgen, die Lösung: …"), attachmentIds: [upload.id], email: { send: true, to: ["anna@alpha.example"] }, sendAt: sendAt.toISOString() }), now);

    const before = await getTicket(f.adminCtx, ticket.id);
    expect(before.firstRespondedAt).toBeNull();
    expect(await prisma.comment.count({ where: { ticketId: ticket.id } })).toBe(1);
    expect(await prisma.mailMessage.count()).toBe(0);
    const timeline = await getTimeline(f.agentCtx, ticket.id);
    expect(timeline.scheduled).toEqual([expect.objectContaining({ id: planned.id, status: "SCHEDULED", mine: true, email: { to: ["anna@alpha.example"], cc: [] }, attachments: [expect.objectContaining({ fileName: "anleitung.png" })] })]);
    expect((await getTimeline(f.adminCtx, ticket.id)).scheduled[0]!.mine).toBe(false);

    // Anhänge geplanter Antworten überstehen das Aufräumen verwaister Uploads.
    expect(await cleanupOrphanAttachments(24, new Date(now.getTime() + 48 * 3_600_000))).toBe(0);
    expect(await processScheduledReplies(new Date(sendAt.getTime() - 60_000))).toEqual({ sent: 0, paused: 0, failed: 0 });
    expect(await processScheduledReplies(sendAt)).toEqual({ sent: 1, paused: 0, failed: 0 });

    const after = await getTicket(f.adminCtx, ticket.id);
    expect(after.firstRespondedAt?.toISOString()).toBe(sendAt.toISOString());
    expect(after.status).toBe("OPEN");
    const row = await prisma.scheduledReply.findUniqueOrThrow({ where: { id: planned.id } });
    expect(row).toMatchObject({ status: "SENT", sentAt: sendAt });
    const comment = await prisma.comment.findUniqueOrThrow({ where: { id: row.commentId! }, include: { attachments: true, mailMessages: true } });
    expect(comment).toMatchObject({ visibility: "PUBLIC", authorUserId: f.agent.id, createdAt: sendAt });
    expect(comment.attachments.map((a) => a.id)).toEqual([upload.id]);
    expect(comment.mailMessages[0]).toMatchObject({ status: "QUEUED", direction: "OUTBOUND" });
    expect((await prisma.auditLog.findFirstOrThrow({ where: { action: "comment.create", entityId: comment.id } })).metadata).toMatchObject({ scheduledReplyId: planned.id, mailTo: ["anna@alpha.example"] });
    expect((await getTimeline(f.agentCtx, ticket.id)).scheduled).toEqual([]);
  });

  it("pausiert, wenn der Kunde inzwischen antwortet, benachrichtigt den Verfasser und sendet nur auf dessen Wunsch", async () => {
    const ticket = await createTicket(f.agentCtx, ticketInput(f));
    const sendAt = new Date(Date.now() + 3_600_000);
    const planned = await scheduleReply(f.agentCtx, ticket.id, scheduleReplySchema.parse({ bodyHtml: html("Wie besprochen …"), sendAt: sendAt.toISOString() }));
    await addComment(f.adminCtx, ticket.id, createCommentSchema.parse({ kind: "CUSTOMER_MESSAGE", contactId: f.contactA.id, bodyHtml: html("Hat sich erledigt, danke!") }));

    expect(await prisma.scheduledReply.findUniqueOrThrow({ where: { id: planned.id } })).toMatchObject({ status: "PAUSED", statusReason: "Kunde hat geantwortet – geplante Antwort pausiert" });
    const note = await prisma.notification.findFirstOrThrow({ where: { type: "SCHEDULED_REPLY_PAUSED" } });
    expect(note).toMatchObject({ userId: f.agent.id, ticketId: ticket.id, title: "Kunde hat geantwortet – geplante Antwort pausiert" });
    expect(await processScheduledReplies(new Date(sendAt.getTime() + 60_000))).toEqual({ sent: 0, paused: 0, failed: 0 });
    expect(await prisma.comment.count({ where: { ticketId: ticket.id, authorUserId: f.agent.id, visibility: "PUBLIC" } })).toBe(0);

    await expect(sendScheduledReplyNow(f.adminCtx, ticket.id, planned.id)).rejects.toBeInstanceOf(ForbiddenError);
    await sendScheduledReplyNow(f.agentCtx, ticket.id, planned.id);
    expect((await prisma.scheduledReply.findUniqueOrThrow({ where: { id: planned.id } })).status).toBe("SENT");
    await expect(sendScheduledReplyNow(f.agentCtx, ticket.id, planned.id)).rejects.toBeInstanceOf(ConflictError);
    expect(await prisma.auditLog.count({ where: { action: { in: ["scheduled_reply.create", "scheduled_reply.paused", "scheduled_reply.send_now"] } } })).toBe(3);
  });

  it("zweite Sicherung im Worker: Kundennachricht nach der Planung pausiert auch ohne den Weg über den Nachrichtenkern", async () => {
    const ticket = await createTicket(f.agentCtx, ticketInput(f));
    const now = new Date();
    const planned = await scheduleReply(f.agentCtx, ticket.id, scheduleReplySchema.parse({ bodyHtml: html("x"), sendAt: new Date(now.getTime() + 120_000).toISOString() }), now);
    await prisma.ticket.update({ where: { id: ticket.id }, data: { lastCustomerMessageAt: new Date(now.getTime() + 1000) } });
    expect(await processScheduledReplies(new Date(now.getTime() + 180_000))).toMatchObject({ paused: 1, sent: 0 });
    expect((await prisma.scheduledReply.findUniqueOrThrow({ where: { id: planned.id } })).status).toBe("PAUSED");
  });

  it("Bearbeiten, Abbrechen, geschlossene Tickets und Prüfungen", async () => {
    const ticket = await createTicket(f.agentCtx, ticketInput(f));
    const at = new Date(Date.now() + 86_400_000).toISOString();
    const upload = await uploadAttachment(f.agentCtx, { ticketRef: ticket.id, fileName: "log.txt", data: Buffer.from("Fehler 42") });
    const one = await scheduleReply(f.agentCtx, ticket.id, scheduleReplySchema.parse({ bodyHtml: html("Entwurf"), attachmentIds: [upload.id], email: { send: true, to: ["anna@alpha.example"], cc: ["chef@alpha.example"] }, sendAt: at }));
    const draft = await cancelScheduledReply(f.agentCtx, ticket.id, one.id, { edit: true });
    expect(draft).toMatchObject({ bodyHtml: "<p>Entwurf</p>", email: { to: ["anna@alpha.example"], cc: ["chef@alpha.example"] }, attachments: [{ id: upload.id, fileName: "log.txt" }] });
    expect((await prisma.scheduledReply.findUniqueOrThrow({ where: { id: one.id } })).status).toBe("CANCELED");

    const two = await scheduleReply(f.agentCtx, ticket.id, scheduleReplySchema.parse({ bodyHtml: html("Zweiter"), sendAt: at }));
    // Administratoren dürfen abbrechen, aber nicht in fremdem Namen senden.
    await cancelScheduledReply(f.adminCtx, ticket.id, two.id);
    expect((await getTimeline(f.agentCtx, ticket.id)).scheduled).toEqual([]);

    const three = await scheduleReply(f.agentCtx, ticket.id, scheduleReplySchema.parse({ bodyHtml: html("Dritter"), sendAt: at }));
    await updateTicket(f.agentCtx, ticket.id, { status: "CLOSED" });
    expect(await processScheduledReplies(new Date(Date.now() + 2 * 86_400_000))).toMatchObject({ failed: 1 });
    expect(await prisma.scheduledReply.findUniqueOrThrow({ where: { id: three.id } })).toMatchObject({ status: "FAILED", statusReason: "Das Ticket ist geschlossen; die Antwort wurde nicht gesendet." });
    expect(await prisma.notification.count({ where: { type: "SCHEDULED_REPLY_FAILED", userId: f.agent.id } })).toBe(1);
    await expect(scheduleReply(f.agentCtx, ticket.id, scheduleReplySchema.parse({ bodyHtml: html("x"), sendAt: at }))).rejects.toBeInstanceOf(ConflictError);

    const open = await createTicket(f.agentCtx, ticketInput(f));
    const past = await callRoute(scheduleRoute, f.agent, { method: "POST", body: { bodyHtml: html("x"), sendAt: new Date(Date.now() - 1000).toISOString() }, params: { id: open.id } });
    expect(past.status).toBe(400);
    const foreign = await callRoute(scheduleRoute, f.restricted, { method: "POST", body: { bodyHtml: html("x"), sendAt: at }, params: { id: (await createTicket(f.adminCtx, ticketInput(f, { organizationId: f.orgB.id, contactId: f.contactB.id }))).id } });
    expect(foreign.status).toBe(404);
    const created = await callRoute(scheduleRoute, f.agent, { method: "POST", body: { bodyHtml: html("Per API"), sendAt: at, setStatus: "PENDING" }, params: { id: String(open.number) } });
    expect(created.status).toBe(201);
    const badStatus = await callRoute(scheduleRoute, f.agent, { method: "POST", body: { bodyHtml: html("x"), sendAt: at, setStatus: "CLOSED" }, params: { id: open.id } });
    expect(badStatus.status).toBe(400);
  });
});
