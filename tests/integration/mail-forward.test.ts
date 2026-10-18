import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DELETE as adminTargetDeleteRoute, PATCH as adminTargetPatchRoute } from "@/app/api/v1/admin/forward-targets/[id]/route";
import { GET as adminTargetsRoute, POST as adminTargetCreateRoute } from "@/app/api/v1/admin/forward-targets/route";
import { GET as targetsRoute } from "@/app/api/v1/forward-targets/route";
import { GET as forwardInfoRoute, POST as forwardRoute } from "@/app/api/v1/tickets/[id]/forward/route";
import { prisma } from "@/lib/db";
import { ConflictError, MailDisabledError, ValidationError } from "@/lib/errors";
import { uploadAttachment } from "@/modules/attachments/service";
import { createSession, SESSION_COOKIE } from "@/modules/auth/session";
import { DEFAULT_ACKNOWLEDGEMENT_HTML } from "@/modules/mail/acknowledgement";
import { updateMailSettings } from "@/modules/mail/admin";
import { getTicketMailInfo } from "@/modules/mail/compose";
import { getTicketForwardInfo } from "@/modules/mail/forward";
import { createForwardTarget } from "@/modules/mail/forward-targets";
import { syncMailbox } from "@/modules/mail/inbound";
import { sendQueuedMail, setOutboundSleep } from "@/modules/mail/outbound";
import { forwardTargetSchema } from "@/modules/mail/schemas";
import { createCommentSchema, forwardTicketSchema, type ForwardTicketInput } from "@/modules/tickets/schemas";
import { addComment, createTicket, forwardTicket, getTicket, getTimeline, updateTicket } from "@/modules/tickets/service";
import { dispatchOutbox } from "@/worker/jobs";
import type { FakeGraph } from "../support/fake-graph";
import { html, seedFixtures, type Fixtures } from "./helpers";
import { createMailbox, disableMail, notificationsOf, PNG, pointAppAtFakeGraph, publicReply, startFakeGraph, stopFakeGraph, ticketInput } from "./mail-helpers";

let fake: FakeGraph;
let f: Fixtures;

const SAP = "support@sap-partner.example";

beforeAll(async () => {
  fake = await startFakeGraph();
  setOutboundSleep(async () => undefined);
});
afterAll(async () => {
  setOutboundSleep(undefined);
  await stopFakeGraph(fake);
});
beforeEach(async () => {
  f = await seedFixtures();
  await prisma.organization.update({ where: { id: f.orgA.id }, data: { domains: ["alpha.example"] } });
  pointAppAtFakeGraph(fake);
  fake.messages.clear();
  fake.sent.length = 0;
  fake.clearFailures();
  fake.forbidden = false;
  fake.resetLog();
  await createMailbox(fake, { signatureHtml: "<p>Freundliche Grüße<br>{{agent.name}}</p>" });
});

const sync = async () => {
  const result = await syncMailbox();
  expect(result.state, result.error).toBe("ok");
  return result.counts;
};
const fwd = (input: ForwardTicketInput) => forwardTicketSchema.parse(input);
const sapTarget = () => createForwardTarget(f.adminCtx, forwardTargetSchema.parse({ name: "SAP Support", address: "Support@SAP-Partner.example", description: "Hersteller-Support SAP Business One" }));

/** Ticket aus einer E-Mail des Kunden – mit einem Anhang (Protokoll). */
async function ticketFromMail() {
  const inbound = fake.deliver({
    from: { address: "anna@alpha.example", name: "Anna Albrecht" },
    subject: "Druckproblem Lieferschein",
    html: "<p>Das Layout ist verschoben.</p>",
    attachments: [{ name: "protokoll.txt", contentType: "text/plain", data: Buffer.from("Fehler 4711 beim Drucken") }],
  });
  await sync();
  const row = await prisma.mailMessage.findFirstOrThrow({ where: { graphId: inbound.id } });
  const ticket = await getTicket(f.adminCtx, row.ticketId!);
  const first = await prisma.comment.findFirstOrThrow({ where: { ticketId: ticket.id }, orderBy: { createdAt: "asc" }, include: { attachments: true } });
  fake.resetLog();
  return { inbound, ticket, first, attachment: first.attachments[0]! };
}

async function forwarded() {
  await sapTarget();
  const base = await ticketFromMail();
  await updateTicket(f.adminCtx, base.ticket.id, { assigneeId: f.agent.id });
  // Vorgemerktes (z. B. eine Eingangsbestätigung) zuerst senden: Danach zählt nur noch die Weiterleitung.
  await dispatchOutbox();
  fake.sent.length = 0;
  const result = await forwardTicket(f.agentCtx, base.ticket.id, fwd({ to: [SAP], bodyHtml: html("Bitte prüfen Sie den Druck."), quoteCommentIds: [base.first.id], attachmentIds: [base.attachment.id], setWaitingThirdParty: true }));
  expect((await dispatchOutbox()).failed).toBe(0);
  expect(fake.sent).toHaveLength(1);
  return { ...base, result, sent: fake.sent[0]! };
}

describe("Weiterleitung an Dritte", () => {
  it("sendet Betreff mit Ticketkennung, eigenen Text, Zitat, Signatur und gewählte Anhänge – nur an den Dritten", async () => {
    const { ticket, result, sent } = await forwarded();

    expect(sent.to).toEqual([SAP]);
    expect(sent.cc).toEqual([]);
    expect(sent.subject).toBe(`WG: Druckproblem Lieferschein [SD-${ticket.number}]`);
    // Eigener Verlauf mit dem Dritten – keine Antwort auf die E-Mail des Kunden.
    expect(sent.replyToId).toBeNull();
    expect(sent.inReplyTo).toBeNull();
    expect(sent.bodyHtml).toContain("Bitte prüfen Sie den Druck.");
    expect(sent.bodyHtml).toContain("Freundliche Grüße<br />Ben Agent");
    expect(sent.bodyHtml).toContain("Weitergeleitete Nachricht");
    expect(sent.bodyHtml).toContain("Anna Albrecht &lt;anna@alpha.example&gt;");
    expect(sent.bodyHtml).toMatch(/<blockquote><p>Das Layout ist verschoben\.<\/p>/);
    expect(sent.attachments).toEqual([{ name: "protokoll.txt", size: 24, contentType: "text/plain" }]);

    const message = await prisma.mailMessage.findUniqueOrThrow({ where: { id: result.mailMessageId } });
    expect(message).toMatchObject({ direction: "OUTBOUND", status: "SENT", isForward: true, commentId: result.id, forwardAttachmentIds: [expect.any(String)] });
    expect(message.toRecipients).toEqual([{ address: SAP, name: "SAP Support" }]);
  });

  it("erscheint als interner Eintrag „Weitergeleitet an …“ und zählt nicht als Antwort an den Kunden", async () => {
    const { ticket, result } = await forwarded();
    const after = await getTicket(f.agentCtx, ticket.id);
    expect(after.status).toBe("WAITING_THIRD_PARTY");
    expect(after.slaPausedAt).not.toBeNull();
    expect(after.firstRespondedAt).toBeNull();
    expect(after.lastAgentReplyAt).toBeNull();
    expect(after.assignee?.id).toBe(f.agent.id);

    const { comments } = await getTimeline(f.agentCtx, ticket.id);
    const entry = comments.find((c) => c.id === result.id)!;
    expect(entry).toMatchObject({ visibility: "INTERNAL", authorType: "AGENT", authorName: "Ben Agent", forward: { kind: "FORWARD", label: "SAP Support" }, bodyHtml: "<p>Bitte prüfen Sie den Druck.</p>" });
    expect(entry.mail).toMatchObject({ direction: "OUTBOUND", forward: true, status: "SENT", to: [{ address: SAP, name: "SAP Support" }] });

    // Protokoll: Empfänger und Umfang, nicht der Text.
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "ticket.forward", ticketId: ticket.id } });
    expect(log.metadata).toMatchObject({ mailTo: [SAP], mailCc: [], quotedMessages: 1, attachments: 1, subject: `WG: Druckproblem Lieferschein [SD-${ticket.number}]` });
    expect(JSON.stringify(log)).not.toContain("Bitte prüfen");
    expect(await prisma.auditLog.count({ where: { action: "comment.create", entityId: result.id } })).toBe(0);

    // Der Verlauf mit dem Kunden bleibt unberührt: Die nächste Antwort an den Kunden zitiert nicht den Dritten.
    const info = await getTicketMailInfo(f.agentCtx, ticket.id);
    expect(info.subjectPreview).toBe(`AW: Druckproblem Lieferschein [SD-${ticket.number}]`);
    expect(info.suggestions.map((s) => s.address)).not.toContain(SAP);
  });

  it("übernimmt die Antwort des Dritten als interne Nachricht, setzt den Status auf „Offen“ und benachrichtigt den Bearbeiter – ohne Eingangsbestätigung", async () => {
    await updateMailSettings(f.adminCtx, { acknowledgementEnabled: true, acknowledgementHtml: DEFAULT_ACKNOWLEDGEMENT_HTML });
    const { ticket, sent } = await forwarded();
    const before = await getTicket(f.agentCtx, ticket.id);
    const outboundBefore = await prisma.mailMessage.count({ where: { direction: "OUTBOUND" } });

    fake.deliver({ from: { address: SAP, name: "SAP Partner Support" }, subject: `AW: WG: Druckproblem Lieferschein [SD-${ticket.number}]`, inReplyTo: sent.internetMessageId, references: [sent.internetMessageId], html: "<p>Bitte Hinweis 123456 einspielen.</p>", attachments: [{ name: "hinweis.png", contentType: "image/png", data: PNG }] });
    expect(await sync()).toMatchObject({ forwardReplies: 1, replies: 0, tickets: 0, unassigned: 0 });

    const reply = await prisma.comment.findFirstOrThrow({ where: { ticketId: ticket.id }, orderBy: { createdAt: "desc" }, include: { attachments: true } });
    expect(reply).toMatchObject({ visibility: "INTERNAL", authorType: "THIRD_PARTY", forward: "FORWARD_REPLY", authorContactId: null, authorUserId: null });
    expect(reply.attachments.map((a) => a.fileName)).toEqual(["hinweis.png"]);
    const row = await prisma.mailMessage.findFirstOrThrow({ where: { commentId: reply.id } });
    expect(row).toMatchObject({ direction: "INBOUND", status: "PROCESSED", isForward: true });

    const after = await getTicket(f.agentCtx, ticket.id);
    expect(after.status).toBe("OPEN");
    expect(after.slaPausedAt).toBeNull();
    expect(after.lastCustomerMessageAt?.getTime()).toBe(before.lastCustomerMessageAt?.getTime());
    expect(after.firstRespondedAt).toBeNull();

    const { comments } = await getTimeline(f.agentCtx, ticket.id);
    expect(comments.at(-1)).toMatchObject({ authorName: "SAP Support", forward: { kind: "FORWARD_REPLY", label: "SAP Support" }, mail: { direction: "INBOUND", forward: true } });

    const notes = await notificationsOf(f.agent.id);
    expect(notes.filter((n) => n.type === "FORWARD_REPLY")).toEqual([expect.objectContaining({ ticketId: ticket.id, title: "Antwort auf Weiterleitung per E-Mail", body: `Von SAP Support (${SAP})` })]);
    expect(notes.some((n) => n.type === "CUSTOMER_REPLY")).toBe(false);
    // Keine Eingangsbestätigung an den Dritten.
    expect(await prisma.mailMessage.count({ where: { direction: "OUTBOUND" } })).toBe(outboundBefore);
  });

  it("ordnet eine Antwort des Weiterleitungsempfängers auch allein über die Ticketkennung im Betreff zu – fremde Absender nicht", async () => {
    const { ticket } = await forwarded();
    fake.deliver({ from: SAP, subject: `Rückfrage zu [SD-${ticket.number}]`, html: "<p>Welche Version ist installiert?</p>" });
    fake.deliver({ from: "fremd@other.example", subject: `Re: [SD-${ticket.number}]`, html: "<p>Werbung</p>" });
    expect(await sync()).toMatchObject({ forwardReplies: 1, unassigned: 1 });
    const internal = await prisma.comment.count({ where: { ticketId: ticket.id, forward: "FORWARD_REPLY" } });
    expect(internal).toBe(1);
  });

  it("behandelt Antworten des Kunden weiterhin als Kundennachricht – auch wenn er im Verlauf der Weiterleitung schreibt", async () => {
    const { ticket, inbound, sent } = await forwarded();
    fake.deliver({ from: "anna@alpha.example", subject: `AW: Druckproblem Lieferschein [SD-${ticket.number}]`, inReplyTo: inbound.internetMessageId!, html: "<p>Gibt es Neuigkeiten?</p>" });
    fake.deliver({ from: "anna@alpha.example", subject: `AW: WG: Druckproblem Lieferschein [SD-${ticket.number}]`, inReplyTo: sent.internetMessageId, html: "<p>Ich habe die Weiterleitung gesehen.</p>" });
    expect(await sync()).toMatchObject({ replies: 2, forwardReplies: 0 });
    const latest = await prisma.comment.findMany({ where: { ticketId: ticket.id }, orderBy: { createdAt: "desc" }, take: 2 });
    expect(latest.map((c) => [c.visibility, c.authorType, c.forward])).toEqual([
      ["PUBLIC", "CONTACT", null],
      ["PUBLIC", "CONTACT", null],
    ]);
    // Kundennachricht im Status „Wartet auf Dritte“: Das Ticket wird wieder geöffnet.
    expect((await getTicket(f.agentCtx, ticket.id)).status).toBe("OPEN");
  });

  it("nimmt Antworten Dritter auch in geschlossenen Tickets auf, ohne den Status zu ändern", async () => {
    const { ticket, sent } = await forwarded();
    await updateTicket(f.agentCtx, ticket.id, { status: "CLOSED" });
    fake.deliver({ from: SAP, subject: `AW: WG: Druckproblem Lieferschein [SD-${ticket.number}]`, inReplyTo: sent.internetMessageId, html: "<p>Spät, aber: erledigt.</p>" });
    expect(await sync()).toMatchObject({ forwardReplies: 1, tickets: 0 });
    expect((await getTicket(f.agentCtx, ticket.id)).status).toBe("CLOSED");
  });
});

describe("Weiterleitung: Schutz des Kunden und interner Notizen", () => {
  it("lehnt Ansprechpartner und Domains des Kunden als Empfänger ab – der Kunde erhält nie eine Weiterleitung", async () => {
    const ticket = await createTicket(f.agentCtx, ticketInput(f));
    await expect(forwardTicket(f.agentCtx, ticket.id, fwd({ to: ["anna@alpha.example"] }))).rejects.toThrow(/gehört zum Kunden dieses Tickets/);
    await expect(forwardTicket(f.agentCtx, ticket.id, fwd({ to: [SAP], cc: ["chef@Alpha.example"] }))).rejects.toBeInstanceOf(ValidationError);
    await expect(forwardTicket(f.agentCtx, ticket.id, fwd({ to: [fake.mailbox] }))).rejects.toBeInstanceOf(ValidationError);
    expect(await prisma.comment.count({ where: { forward: { not: null } } })).toBe(0);
    expect(await prisma.mailMessage.count()).toBe(0);
  });

  it("zitiert keine internen Notizen und sendet keine Anhänge anderer Tickets", async () => {
    const ticket = await createTicket(f.agentCtx, ticketInput(f));
    const note = await addComment(f.agentCtx, ticket.id, createCommentSchema.parse({ kind: "INTERNAL_NOTE", bodyHtml: html("Kennwort: geheim") }));
    await expect(forwardTicket(f.agentCtx, ticket.id, fwd({ to: [SAP], quoteCommentIds: [note.id] }))).rejects.toThrow(/Zitiert werden können nur/);

    const other = await createTicket(f.agentCtx, ticketInput(f, { subject: "Anderes Ticket" }));
    const upload = await uploadAttachment(f.agentCtx, { ticketRef: other.id, fileName: "fremd.txt", data: Buffer.from("x") });
    await addComment(f.agentCtx, other.id, createCommentSchema.parse({ kind: "INTERNAL_NOTE", bodyHtml: html("Anhang"), attachmentIds: [upload.id] }));
    await expect(forwardTicket(f.agentCtx, ticket.id, fwd({ to: [SAP], attachmentIds: [upload.id] }))).rejects.toThrow(/gehört nicht zu diesem Ticket/);
    expect(await prisma.mailMessage.count()).toBe(0);
  });

  it("die Datenbank verhindert den Versand einer internen Notiz und Weiterleitungen an den Kunden", async () => {
    const ticket = await createTicket(f.agentCtx, ticketInput(f));
    const note = await addComment(f.agentCtx, ticket.id, createCommentSchema.parse({ kind: "INTERNAL_NOTE", bodyHtml: html("Nur intern") }));
    const mailbox = await prisma.mailbox.findFirstOrThrow();
    const base = { mailboxId: mailbox.id, direction: "OUTBOUND" as const, status: "QUEUED" as const, fromAddress: mailbox.address, subject: "x", bodyHtml: "<p>x</p>", bodyText: "x", organizationId: f.orgA.id, ticketId: ticket.id };
    // Interne Notiz – weder als Antwort noch als „Weiterleitung“ versendbar.
    await expect(prisma.mailMessage.create({ data: { ...base, commentId: note.id, toRecipients: [{ address: SAP }] } })).rejects.toThrow(/Interne Notizen können nicht per E-Mail versendet werden/);
    await expect(prisma.mailMessage.create({ data: { ...base, commentId: note.id, isForward: true, toRecipients: [{ address: SAP }] } })).rejects.toThrow(/Weiterleitungsnachricht/);
    // Eine echte Weiterleitung darf nicht an den Kunden gehen – und eine Nachricht nicht nachträglich zur Weiterleitung werden.
    await sapTarget();
    const forward = await forwardTicket(f.agentCtx, ticket.id, fwd({ to: [SAP] }));
    await expect(prisma.mailMessage.create({ data: { ...base, commentId: forward.id, isForward: true, toRecipients: [{ address: "einkauf@alpha.example" }] } })).rejects.toThrow(/nicht an den Kunden des Tickets/);
    await expect(prisma.mailMessage.create({ data: { ...base, commentId: forward.id, isForward: true, toRecipients: [{ address: SAP }], ccRecipients: [{ address: "anna@alpha.example" }] } })).rejects.toThrow(/nicht an den Kunden des Tickets/);
    await expect(prisma.mailMessage.update({ where: { id: forward.mailMessageId }, data: { ccRecipients: [{ address: "anna@alpha.example" }] } })).rejects.toThrow(/nicht an den Kunden des Tickets/);
    await expect(prisma.mailMessage.update({ where: { id: forward.mailMessageId }, data: { isForward: false } })).rejects.toThrow(/Weiterleitung ist, kann nicht geändert werden/);
    await expect(prisma.comment.update({ where: { id: note.id }, data: { forward: "FORWARD" } })).rejects.toThrow(/Art einer Nachricht/);
    await expect(prisma.comment.update({ where: { id: forward.id }, data: { forward: null } })).rejects.toThrow(/Art einer Nachricht/);
  });

  it("verweigert Weiterleitungen ohne Anbindung und an geschlossenen Tickets", async () => {
    const ticket = await createTicket(f.agentCtx, ticketInput(f));
    await updateTicket(f.agentCtx, ticket.id, { status: "CLOSED" });
    await expect(forwardTicket(f.agentCtx, ticket.id, fwd({ to: [SAP] }))).rejects.toBeInstanceOf(ConflictError);
    const open = await createTicket(f.agentCtx, ticketInput(f));
    await prisma.mailbox.updateMany({ data: { isActive: false } });
    await expect(forwardTicket(f.agentCtx, open.id, fwd({ to: [SAP] }))).rejects.toBeInstanceOf(MailDisabledError);
    disableMail();
    try {
      await expect(forwardTicket(f.agentCtx, open.id, fwd({ to: [SAP] }))).rejects.toBeInstanceOf(MailDisabledError);
      expect((await getTicketForwardInfo(f.agentCtx, open.id)).enabled).toBe(false);
    } finally {
      pointAppAtFakeGraph(fake);
    }
    expect(await prisma.comment.count({ where: { forward: { not: null } } })).toBe(0);
  });

  it("öffentliche Antworten an den Kunden laufen unverändert – auch nach einer Weiterleitung", async () => {
    const { ticket, inbound } = await forwarded();
    await addComment(f.agentCtx, ticket.id, publicReply("Wir haben den Hersteller eingeschaltet.", { to: ["anna@alpha.example"] }));
    await sendQueuedMail();
    const reply = fake.sent.at(-1)!;
    expect(reply.to).toEqual(["anna@alpha.example"]);
    expect(reply.subject).toBe(`AW: Druckproblem Lieferschein [SD-${ticket.number}]`);
    expect(reply.replyToId).toBe(inbound.id);
    expect((await getTicket(f.agentCtx, ticket.id)).firstRespondedAt).not.toBeNull();
  });
});

async function request<P extends Record<string, string>>(route: (req: NextRequest, ctx: { params: Promise<P> }) => Promise<Response>, user: { id: string } | null, options: { method?: string; body?: unknown; params?: P } = {}) {
  const token = user ? (await createSession({ userId: user.id, authMethod: "DEV" })).token : null;
  const req = new NextRequest("http://localhost:3000/api/v1/x", {
    method: options.method ?? "GET",
    headers: { ...(token ? { cookie: `${SESSION_COOKIE}=${token}` } : {}), ...(options.body !== undefined ? { "content-type": "application/json", origin: "http://localhost:3000" } : {}) },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const res = await route(req, { params: Promise.resolve(options.params ?? ({} as P)) });
  return { status: res.status, json: res.status === 204 ? null : ((await res.json()) as Record<string, unknown>) };
}

describe("Weiterleitungsziele und Schnittstelle", () => {
  it("Ziele verwalten nur Administratoren – mit Protokoll; Agenten sehen nur aktive Ziele", async () => {
    expect((await request(adminTargetCreateRoute, f.agent, { method: "POST", body: { name: "SAP Support", address: SAP } })).status).toBe(403);
    expect((await request(adminTargetsRoute, f.agent)).status).toBe(403);

    const created = await request(adminTargetCreateRoute, f.admin, { method: "POST", body: { name: "SAP Support", address: "Support@SAP-Partner.example" } });
    expect(created.status).toBe(201);
    const id = String(created.json!.id);
    expect((await request(adminTargetCreateRoute, f.admin, { method: "POST", body: { name: "SAP Support", address: "x@y.example" } })).status).toBe(409);
    expect((await request(adminTargetCreateRoute, f.admin, { method: "POST", body: { name: "Kaputt", address: "keine-adresse" } })).status).toBe(400);
    expect((await request(adminTargetCreateRoute, f.admin, { method: "POST", body: { name: "Postfach", address: fake.mailbox } })).status).toBe(400);
    const other = await request(adminTargetCreateRoute, f.admin, { method: "POST", body: { name: "Datev Hotline", address: "hotline@datev.example", isActive: false } });

    expect((await request(adminTargetPatchRoute, f.agent, { method: "PATCH", params: { id }, body: { name: "Neu" } })).status).toBe(403);
    expect((await request(adminTargetPatchRoute, f.admin, { method: "PATCH", params: { id }, body: { description: "SAP Business One" } })).status).toBe(200);

    const list = await request(adminTargetsRoute, f.admin);
    expect((list.json as unknown as { name: string; address: string }[]).map((t) => [t.name, t.address])).toEqual([
      ["Datev Hotline", "hotline@datev.example"],
      ["SAP Support", SAP],
    ]);
    const active = await request(targetsRoute, f.agent);
    expect((active.json as unknown as { name: string }[]).map((t) => t.name)).toEqual(["SAP Support"]);

    expect((await request(adminTargetDeleteRoute, f.agent, { method: "DELETE", params: { id } })).status).toBe(403);
    expect((await request(adminTargetDeleteRoute, f.admin, { method: "DELETE", params: { id: String(other.json!.id) } })).status).toBe(204);
    expect((await request(adminTargetDeleteRoute, f.admin, { method: "DELETE", params: { id: "gibt-es-nicht" } })).status).toBe(404);

    const actions = (await prisma.auditLog.findMany({ where: { entityType: "forward_target" }, orderBy: { at: "asc" } })).map((a) => a.action);
    expect(actions).toEqual(["forward_target.create", "forward_target.create", "forward_target.update", "forward_target.delete"]);
  });

  it("GET und POST /tickets/:id/forward: Vorschläge ohne Kundenadressen, Vorauswahl der ersten Kundennachricht, Kundentrennung", async () => {
    await sapTarget();
    const { ticket, first, attachment } = await ticketFromMail();
    const info = await request(forwardInfoRoute, f.agent, { params: { id: String(ticket.number) } });
    expect(info.status).toBe(200);
    expect(info.json).toMatchObject({
      enabled: true,
      subjectPreview: `WG: Druckproblem Lieferschein [SD-${ticket.number}]`,
      targets: [{ name: "SAP Support", address: SAP }],
      defaultQuoteIds: [first.id],
      attachments: [{ id: attachment.id, fileName: "protokoll.txt", fromCustomer: true, internal: false }],
      customer: { addresses: ["anna@alpha.example"], domains: ["alpha.example"] },
      closed: false,
    });
    expect((info.json!.suggestions as { address: string }[]).map((s) => s.address)).toEqual([SAP]);

    // Kunde B ist für die eingeschränkte Benutzerin nicht sichtbar.
    const ticketB = await createTicket(f.adminCtx, ticketInput(f, { organizationId: f.orgB.id, contactId: f.contactB.id }));
    expect((await request(forwardInfoRoute, f.restricted, { params: { id: ticketB.id } })).status).toBe(404);
    expect((await request(forwardRoute, f.restricted, { method: "POST", params: { id: ticketB.id }, body: { to: [SAP] } })).status).toBe(404);

    expect((await request(forwardRoute, f.agent, { method: "POST", params: { id: ticket.id }, body: { to: [] } })).status).toBe(400);
    const created = await request(forwardRoute, f.agent, { method: "POST", params: { id: ticket.id }, body: { to: [SAP], bodyHtml: "<p>Bitte prüfen</p>", quoteCommentIds: [first.id] } });
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({ visibility: "INTERNAL", mailMessageId: expect.any(String) });
  });
});
