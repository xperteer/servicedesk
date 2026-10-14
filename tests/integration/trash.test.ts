import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as bulkDeleteRoute } from "@/app/api/v1/tickets/bulk-delete/route";
import { POST as bulkPurgeRoute } from "@/app/api/v1/tickets/bulk-purge/route";
import { POST as purgeRoute } from "@/app/api/v1/tickets/[id]/purge/route";
import { POST as restoreRoute } from "@/app/api/v1/tickets/[id]/restore/route";
import { DELETE as deleteRoute, GET as ticketRoute } from "@/app/api/v1/tickets/[id]/route";
import { prisma } from "@/lib/db";
import { ConflictError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { getAttachmentFile, uploadAttachment } from "@/modules/attachments/service";
import { storage } from "@/modules/attachments/storage";
import { createSession, SESSION_COOKIE } from "@/modules/auth/session";
import { getMailStatus } from "@/modules/mail/admin";
import { syncMailbox } from "@/modules/mail/inbound";
import { listTriageMessages, reprocessMailMessage } from "@/modules/mail/triage";
import { listNotifications, notify } from "@/modules/notifications/service";
import { getOrganization, listOrganizations } from "@/modules/organizations/service";
import { globalSearch } from "@/modules/search/service";
import { addComment, countTickets, createTicket, getTicket, getTimeline, linkTickets, listTickets, mergeTickets, updateTicket } from "@/modules/tickets/service";
import { createCommentSchema } from "@/modules/tickets/schemas";
import { bulkDeleteTickets, bulkRestoreTickets, deleteTicket, purgeExpiredTickets, purgeTicket, restoreTicket } from "@/modules/tickets/trash";
import { listViews } from "@/modules/tickets/views";
import { createTimeEntry, deleteTimeEntry, discardTimer, setApproval, startTimer } from "@/modules/time/service";
import { createTimeEntrySchema } from "@/modules/time/schemas";
import { JOBS, processDueDates, scanSla } from "@/worker/jobs";
import type { FakeGraph } from "../support/fake-graph";
import { html, seedFixtures, type Fixtures } from "./helpers";
import { createMailbox, PNG, startFakeGraph, stopFakeGraph, ticketInput } from "./mail-helpers";

let fake: FakeGraph;
let f: Fixtures;

beforeAll(async () => {
  fake = await startFakeGraph();
});
afterAll(async () => {
  await stopFakeGraph(fake);
});
beforeEach(async () => {
  f = await seedFixtures();
  await prisma.organization.update({ where: { id: f.orgA.id }, data: { domains: ["alpha.example"] } });
  fake.messages.clear();
  fake.sent.length = 0;
  fake.clearFailures();
  fake.resetLog();
  await createMailbox(fake);
});

const DAY = 86_400_000;
const note = (text: string) => createCommentSchema.parse({ kind: "INTERNAL_NOTE", bodyHtml: html(text) });
const ids = (list: { items: { id: string }[] }) => list.items.map((t) => t.id);

async function ticketWithContent(subject = "Druckerwarteschlange hängt Papierkorbtest") {
  const t = await createTicket(f.agentCtx, ticketInput(f, { subject, assigneeId: f.agent.id, dueAt: new Date(Date.now() - 60_000).toISOString() }));
  await addComment(f.agentCtx, t.id, note("Spoolerdienst neu gestartet, Zauberwort Quokkaplan"));
  const file = await uploadAttachment(f.agentCtx, { ticketRef: t.id, commentId: t.firstCommentId, fileName: "screenshot.png", data: PNG });
  return { ...t, attachmentId: file.id };
}

describe("Papierkorb: Löschen blendet das Ticket überall aus", () => {
  it("verschwindet aus Listen, Zählern, Suche, Kundenseite, Benachrichtigungen und Worker-Jobs – nur der Papierkorb zeigt es", async () => {
    const t = await ticketWithContent();
    const other = await createTicket(f.agentCtx, ticketInput(f, { subject: "Anderes Ticket bleibt sichtbar" }));
    await notify(prisma, { userId: f.agent.id, type: "TICKET_ASSIGNED", title: "Ihnen wurde ein Ticket zugewiesen", ticketId: t.id });
    expect((await listNotifications(f.agentCtx)).items).toHaveLength(1);
    const openBefore = (await listOrganizations(f.agentCtx)).find((o) => o.id === f.orgA.id)!.openTicketCount;

    const now = new Date();
    const deleted = await deleteTicket(f.agentCtx, String(t.number), now);
    expect(deleted.purgeAt.getTime() - now.getTime()).toBe(30 * DAY);

    expect(ids(await listTickets(f.agentCtx, { filter: {} }))).toEqual([other.id]);
    expect(ids(await listTickets(f.agentCtx, { filter: { q: "Quokkaplan" } }))).toEqual([]);
    expect(ids(await listTickets(f.agentCtx, { filter: { q: String(t.number) } }))).toEqual([]);
    expect(await countTickets(f.agentCtx, {})).toBe(1);
    expect((await listViews(f.agentCtx)).every((v) => v.count <= 1)).toBe(true);
    expect((await globalSearch(f.agentCtx, "Quokkaplan")).tickets).toEqual([]);
    expect((await globalSearch(f.agentCtx, `#${t.number}`)).tickets).toEqual([]);
    expect((await listOrganizations(f.agentCtx)).find((o) => o.id === f.orgA.id)!.openTicketCount).toBe(openBefore - 1);
    expect(Object.values((await getOrganization(f.agentCtx, f.orgA.id)).ticketCounts).reduce((a, b) => a! + b!, 0)).toBe(1);
    expect(await listNotifications(f.agentCtx)).toMatchObject({ unread: 0, items: [] });
    // Fälligkeit erreicht – aber das Ticket liegt im Papierkorb: keine Meldung, keine SLA-Überwachung.
    expect(await processDueDates()).toBe(0);
    await scanSla(new Date(Date.now() + 30 * DAY));
    expect(await prisma.notification.count({ where: { ticketId: t.id, type: { in: ["DUE_DATE_REACHED", "SLA_AT_RISK", "SLA_BREACHED"] } } })).toBe(0);

    // Nur der Papierkorb zeigt es – samt Löschzeitpunkt, Löschendem und Termin der endgültigen Löschung; dort auch suchbar.
    const trash = await listTickets(f.agentCtx, { filter: { trash: true }, sort: "deletedAt", dir: "desc" });
    expect(trash.items).toMatchObject([{ id: t.id, deletedBy: { id: f.agent.id, name: "Ben Agent" } }]);
    expect(new Date(trash.items[0]!.purgeAt!).getTime()).toBe(deleted.purgeAt.getTime());
    expect(ids(await listTickets(f.agentCtx, { filter: { trash: true, q: "Quokkaplan" } }))).toEqual([t.id]);
    expect(await countTickets(f.agentCtx, { trash: true })).toBe(1);

    // Direkt geöffnet: lesbar, mit Hinweis; Verlauf und Anhänge bleiben lesbar.
    const detail = await getTicket(f.agentCtx, String(t.number));
    expect(detail.deletedAt?.getTime()).toBe(now.getTime());
    expect(detail.deletedBy).toEqual({ id: f.agent.id, name: "Ben Agent" });
    const timeline = await getTimeline(f.agentCtx, t.id);
    expect(timeline.events.map((e) => e.action)).toContain("ticket.delete");
    await expect(getAttachmentFile(f.agentCtx, t.attachmentId)).resolves.toBeTruthy();
  });

  it("ist schreibgeschützt: keine Änderungen, Nachrichten, Zeiten, Timer, Anhänge, Verknüpfungen", async () => {
    const t = await ticketWithContent();
    const other = await createTicket(f.agentCtx, ticketInput(f, { subject: "Zielticket" }));
    await deleteTicket(f.agentCtx, t.id);
    const trashed = new RegExp(`Ticket #${t.number} liegt im Papierkorb`);
    await expect(updateTicket(f.agentCtx, t.id, { priority: "HIGH" })).rejects.toThrow(trashed);
    await expect(addComment(f.agentCtx, t.id, note("noch etwas"))).rejects.toThrow(ConflictError);
    await expect(createTimeEntry(f.agentCtx, createTimeEntrySchema.parse({ ticketId: t.id, serviceTypeId: f.support.id, workDate: "2026-10-15", durationMinutes: 15, description: "Nacharbeit" }))).rejects.toThrow(trashed);
    await expect(startTimer(f.agentCtx, t.id)).rejects.toThrow(trashed);
    await expect(uploadAttachment(f.agentCtx, { ticketRef: t.id, fileName: "x.txt", data: Buffer.from("x") })).rejects.toThrow(trashed);
    await expect(linkTickets(f.agentCtx, other.id, t.id, "RELATES_TO")).rejects.toThrow(trashed);
    await expect(mergeTickets(f.agentCtx, other.id, t.id)).rejects.toThrow(trashed);
    await expect(deleteTicket(f.agentCtx, t.id)).rejects.toThrow(/bereits im Papierkorb/);
  });

  it("Wiederherstellen bringt das Ticket unverändert zurück – mit Protokoll", async () => {
    const t = await ticketWithContent();
    await deleteTicket(f.agentCtx, t.id);
    await expect(restoreTicket(f.agentCtx, String(t.number))).resolves.toMatchObject({ id: t.id });
    expect(ids(await listTickets(f.agentCtx, { filter: { q: "Quokkaplan" } }))).toEqual([t.id]);
    const ticket = await getTicket(f.agentCtx, t.id);
    expect(ticket).toMatchObject({ deletedAt: null, deletedBy: null, purgeAt: null, assignee: { id: f.agent.id } });
    expect(await countTickets(f.agentCtx, { trash: true })).toBe(0);
    const actions = (await prisma.auditLog.findMany({ where: { ticketId: t.id }, orderBy: { at: "asc" } })).map((a) => a.action);
    expect(actions.slice(-2)).toEqual(["ticket.delete", "ticket.restore"]);
    await expect(restoreTicket(f.agentCtx, t.id)).rejects.toThrow(/nicht im Papierkorb/);
  });

  it("Massenaktion: löscht, was geht, und nennt den Grund für den Rest", async () => {
    const a = await createTicket(f.agentCtx, ticketInput(f, { subject: "Erstes Ticket" }));
    const b = await createTicket(f.agentCtx, ticketInput(f, { subject: "Zweites Ticket mit Zeit" }));
    await createTimeEntry(f.agentCtx, createTimeEntrySchema.parse({ ticketId: b.id, serviceTypeId: f.support.id, workDate: "2026-10-15", durationMinutes: 30, description: "Analyse" }));
    const foreign = await createTicket(f.adminCtx, ticketInput(f, { subject: "Fremder Kunde", organizationId: f.orgB.id, contactId: f.contactB.id }));
    const result = await bulkDeleteTickets(f.restrictedCtx, [a.id, b.id, foreign.id]);
    expect(result.done).toBe(1);
    expect(result.skipped).toEqual([
      { id: b.id, reason: expect.stringMatching(/Zeitbuchung.*Bitte entfernen Sie die Zeiten vorher/) },
      { id: foreign.id, reason: "Ticket wurde nicht gefunden." },
    ]);
    expect((await bulkRestoreTickets(f.agentCtx, [a.id, b.id])).skipped).toEqual([{ id: b.id, reason: `Ticket #${b.number} liegt nicht im Papierkorb.` }]);
  });
});

describe("Papierkorb: Zeiten, Timer und Versand verhindern das Löschen", () => {
  it("verlangt, Zeitbuchungen vorher zu entfernen – freigegebene erst nach Rücknahme der Freigabe", async () => {
    const t = await createTicket(f.agentCtx, ticketInput(f));
    const entry = await createTimeEntry(f.agentCtx, createTimeEntrySchema.parse({ ticketId: t.id, serviceTypeId: f.support.id, workDate: "2026-10-15", durationMinutes: 30, description: "Analyse" }));
    await expect(deleteTicket(f.agentCtx, t.id)).rejects.toThrow(`Ticket #${t.number} hat eine Zeitbuchung und kann nicht gelöscht werden. Bitte entfernen Sie die Zeiten vorher (Freigaben zurücknehmen, Buchungen löschen).`);
    await setApproval(f.agentCtx, [entry.id], true);
    await expect(deleteTicket(f.agentCtx, t.id)).rejects.toThrow(/davon 1 freigegeben/);
    await setApproval(f.agentCtx, [entry.id], false);
    await deleteTimeEntry(f.agentCtx, entry.id);
    await expect(deleteTicket(f.agentCtx, t.id)).resolves.toMatchObject({ id: t.id });
  });

  it("verlangt, Timer vorher zu stoppen oder zu verwerfen", async () => {
    const t = await createTicket(f.agentCtx, ticketInput(f));
    const timer = await startTimer(f.agentCtx, t.id);
    await expect(deleteTicket(f.adminCtx, t.id)).rejects.toThrow(`Auf Ticket #${t.number} läuft ein Timer (Ben Agent). Bitte den Timer zuerst stoppen und buchen oder verwerfen.`);
    await discardTimer(f.agentCtx, timer.id);
    await expect(deleteTicket(f.adminCtx, t.id)).resolves.toBeTruthy();
  });

  it("wartet, bis eine E-Mail gesendet ist", async () => {
    const t = await createTicket(f.agentCtx, ticketInput(f));
    await addComment(f.agentCtx, t.id, createCommentSchema.parse({ kind: "PUBLIC_REPLY", bodyHtml: html("Wir kümmern uns."), email: { send: true, to: ["anna@alpha.example"] } }));
    await expect(deleteTicket(f.agentCtx, t.id)).rejects.toThrow(/wird gerade eine E-Mail gesendet/);
    await JOBS["mail.send"].run();
    await expect(deleteTicket(f.agentCtx, t.id)).resolves.toBeTruthy();
    // Fehlgeschlagene oder gesendete E-Mails von Tickets im Papierkorb zählen im E-Mail-Eingang nicht mit.
    expect((await getMailStatus(f.agentCtx)).counts).toMatchObject({ failedOutbound: 0, queuedOutbound: 0 });
  });
});

describe("Papierkorb: endgültig löschen", () => {
  it("nur Administratoren, nur aus dem Papierkorb; entfernt Nachrichten, Anhänge samt Dateien, Suchindex – das Audit-Log bleibt", async () => {
    const t = await ticketWithContent();
    const target = await createTicket(f.agentCtx, ticketInput(f, { subject: "Verknüpftes Ticket" }));
    await linkTickets(f.agentCtx, target.id, t.id, "RELATES_TO");
    const storageKey = (await prisma.attachment.findUniqueOrThrow({ where: { id: t.attachmentId } })).storageKey;
    expect(await storage().exists(storageKey)).toBe(true);

    await expect(purgeTicket(f.adminCtx, t.id)).rejects.toThrow(/nicht im Papierkorb/);
    await deleteTicket(f.agentCtx, t.id);
    // Die Verknüpfung erscheint beim anderen Ticket nicht mehr, solange das Ticket im Papierkorb liegt.
    expect((await getTicket(f.agentCtx, target.id)).links).toEqual([]);
    await expect(purgeTicket(f.agentCtx, t.id)).rejects.toThrow(ForbiddenError);
    await expect(purgeTicket(f.adminCtx, String(t.number))).resolves.toMatchObject({ id: t.id, number: t.number });

    expect(await prisma.ticket.findUnique({ where: { id: t.id } })).toBeNull();
    expect(await prisma.comment.count({ where: { ticketId: t.id } })).toBe(0);
    expect(await prisma.attachment.count({ where: { ticketId: t.id } })).toBe(0);
    expect(await prisma.searchDocument.count({ where: { ticketId: t.id } })).toBe(0);
    expect(await prisma.ticketLink.count()).toBe(0);
    expect(await storage().exists(storageKey)).toBe(false);
    await expect(getTicket(f.adminCtx, t.id)).rejects.toThrow(NotFoundError);
    // Das Protokoll ist unveränderlich und hängt nicht am Ticket: alle Einträge sind noch da, ergänzt um ticket.purge.
    const audit = await prisma.auditLog.findMany({ where: { ticketId: t.id }, orderBy: { at: "asc" } });
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["ticket.create", "comment.create", "attachment.upload", "ticket.link", "ticket.delete", "ticket.purge"]));
    expect(audit.at(-1)).toMatchObject({ action: "ticket.purge", actorUserId: f.admin.id, metadata: { number: t.number, reason: "manual", attachments: 1 } });
  });

  it("der Worker löscht nach Ablauf der Aufbewahrungsfrist – nicht vorher, nicht nach dem Wiederherstellen", async () => {
    const day0 = new Date("2026-10-01T08:00:00Z");
    const expired = await createTicket(f.agentCtx, ticketInput(f, { subject: "Läuft ab" }));
    const restored = await createTicket(f.agentCtx, ticketInput(f, { subject: "Wird zurückgeholt" }));
    const recent = await createTicket(f.agentCtx, ticketInput(f, { subject: "Erst später gelöscht" }));
    await deleteTicket(f.agentCtx, expired.id, day0);
    await deleteTicket(f.agentCtx, restored.id, day0);
    await deleteTicket(f.agentCtx, recent.id, new Date(day0.getTime() + 10 * DAY));
    await restoreTicket(f.agentCtx, restored.id);

    expect(await purgeExpiredTickets(new Date(day0.getTime() + 29 * DAY))).toBe(0);
    expect(await purgeExpiredTickets(new Date(day0.getTime() + 30 * DAY + 60_000))).toBe(1);
    expect(await prisma.ticket.findUnique({ where: { id: expired.id } })).toBeNull();
    expect(await prisma.ticket.findUnique({ where: { id: restored.id } })).not.toBeNull();
    expect(await prisma.ticket.findUnique({ where: { id: recent.id } })).not.toBeNull();
    expect(await prisma.auditLog.findFirst({ where: { action: "ticket.purge", ticketId: expired.id } })).toMatchObject({ actorType: "WORKER", metadata: { reason: "retention" } });
    expect(Object.keys(JOBS)).toContain("tickets.purge-trash");
  });
});

describe("Papierkorb und E-Mail", () => {
  const sync = async (now?: Date) => {
    const result = await syncMailbox(now);
    expect(result.state, result.error).toBe("ok");
    return result.counts;
  };

  it("eine E-Mail eines gelöschten Tickets kommt weder beim nächsten Abruf noch nach dem endgültigen Löschen zurück", async () => {
    const mail = fake.deliver({ from: { address: "anna@alpha.example", name: "Anna Albrecht" }, subject: "Spam-Verdacht Gewinnspiel", html: "<p>Sie haben gewonnen!</p>" });
    expect(await sync()).toMatchObject({ tickets: 1 });
    const row = await prisma.mailMessage.findFirstOrThrow({ where: { graphId: mail.id } });
    const ticket = await getTicket(f.adminCtx, row.ticketId!);
    await deleteTicket(f.adminCtx, ticket.id);

    // Der Abruf beginnt neu (z. B. verworfener Delta-Stand): Die E-Mail ist bekannt und wird übersprungen.
    await prisma.mailSyncState.deleteMany();
    expect(await sync()).toMatchObject({ fetched: 0, tickets: 0 });

    await purgeTicket(f.adminCtx, ticket.id);
    const tombstone = await prisma.mailMessage.findUniqueOrThrow({ where: { id: row.id } });
    expect(tombstone).toMatchObject({ graphId: mail.id, internetMessageId: mail.internetMessageId, fromAddress: "anna@alpha.example", status: "IGNORED", ticketId: null, commentId: null, organizationId: null, subject: "", bodyHtml: "", bodyText: "", headers: null, toRecipients: [] });
    expect(tombstone.purgedAt).not.toBeNull();
    expect(tombstone.statusReason).toBe(`Ticket #${ticket.number} wurde endgültig gelöscht.`);

    await prisma.mailSyncState.deleteMany();
    expect(await sync()).toMatchObject({ fetched: 0, tickets: 0 });
    expect(await prisma.ticket.count()).toBe(0);
    // Der Rest erscheint nirgends und lässt sich nicht erneut verarbeiten.
    expect((await listTriageMessages(f.adminCtx, { status: "IGNORED", limit: 50 })).items).toEqual([]);
    await expect(reprocessMailMessage(f.adminCtx, row.id)).rejects.toThrow(NotFoundError);
  });

  it("eine Antwort auf ein Ticket im Papierkorb wird ein neues Ticket – sie landet nicht im gelöschten", async () => {
    const t = await createTicket(f.agentCtx, ticketInput(f, { subject: "Lizenzfrage" }));
    await deleteTicket(f.agentCtx, t.id);
    fake.deliver({ from: { address: "anna@alpha.example", name: "Anna Albrecht" }, subject: `AW: Lizenzfrage [SD-${t.number}]`, html: "<p>Gibt es Neuigkeiten?</p>" });
    expect(await sync()).toMatchObject({ tickets: 1, replies: 0 });
    expect(await prisma.comment.count({ where: { ticketId: t.id } })).toBe(1);
    const fresh = await listTickets(f.agentCtx, { filter: {} });
    expect(fresh.total).toBe(1);
    expect(fresh.items[0]!.id).not.toBe(t.id);
    expect(fresh.items[0]!.subject).toContain("Lizenzfrage");
    // Unbekannter Absender mit derselben Kennung: „Nicht zugeordnet“ wie ohne Ticket.
    fake.deliver({ from: "fremd@unbekannt.example", subject: `AW: Lizenzfrage [SD-${t.number}]`, html: "<p>?</p>" });
    expect(await sync()).toMatchObject({ unassigned: 1 });
  });
});

describe("Papierkorb: Kundentrennung und API", () => {
  async function call<P extends Record<string, string>>(route: (req: NextRequest, ctx: { params: Promise<P> }) => Promise<Response>, user: { id: string }, options: { method?: string; params?: P; body?: unknown } = {}) {
    const { token } = await createSession({ userId: user.id, authMethod: "DEV" });
    const req = new NextRequest("http://localhost:3000/api/v1/tickets/x", {
      method: options.method ?? "POST",
      headers: { cookie: `${SESSION_COOKIE}=${token}`, origin: "http://localhost:3000", ...(options.body ? { "content-type": "application/json" } : {}) },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const res = await route(req, { params: Promise.resolve(options.params ?? ({} as P)) });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> & { error?: { code: string; message: string } } };
  }

  it("fremde Kunden bleiben unsichtbar; Endgültig löschen ist Administratoren vorbehalten", async () => {
    const own = await createTicket(f.restrictedCtx, ticketInput(f, { subject: "Eigener Kunde" }));
    const foreign = await createTicket(f.adminCtx, ticketInput(f, { subject: "Fremder Kunde", organizationId: f.orgB.id, contactId: f.contactB.id }));
    await expect(deleteTicket(f.restrictedCtx, foreign.id)).rejects.toThrow(NotFoundError);
    await deleteTicket(f.adminCtx, foreign.id);
    await deleteTicket(f.restrictedCtx, own.id);
    expect(ids(await listTickets(f.restrictedCtx, { filter: { trash: true } }))).toEqual([own.id]);
    await expect(restoreTicket(f.restrictedCtx, foreign.id)).rejects.toThrow(NotFoundError);
    await expect(getTicket(f.restrictedCtx, foreign.id)).rejects.toThrow(NotFoundError);

    // API: Agenten dürfen löschen und wiederherstellen, nicht endgültig löschen.
    expect((await call(purgeRoute, f.agent, { params: { id: own.id } })).status).toBe(403);
    expect((await call(bulkPurgeRoute, f.agent, { body: { ticketIds: [own.id] } })).status).toBe(403);
    expect((await call(restoreRoute, f.agent, { params: { id: String(own.number) } })).status).toBe(200);
    const again = await call(deleteRoute, f.agent, { method: "DELETE", params: { id: own.id } });
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({ id: own.id, number: own.number });
    const shown = await call(ticketRoute, f.agent, { method: "GET", params: { id: String(own.number) } });
    expect(shown.json).toMatchObject({ id: own.id, deletedBy: { name: "Ben Agent" } });
    const conflict = await call(deleteRoute, f.agent, { method: "DELETE", params: { id: own.id } });
    expect(conflict).toMatchObject({ status: 409, json: { error: { code: "conflict" } } });
    expect((await call(bulkDeleteRoute, f.agent, { body: { ticketIds: [] } })).status).toBe(400);
    const purged = await call(bulkPurgeRoute, f.admin, { body: { ticketIds: [own.id, foreign.id] } });
    expect(purged).toMatchObject({ status: 200, json: { done: 2, skipped: [] } });
    expect(await prisma.ticket.count({ where: { id: { in: [own.id, foreign.id] } } })).toBe(0);
  });
});
