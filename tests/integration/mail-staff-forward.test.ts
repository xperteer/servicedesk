import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { ruleSchema } from "@/modules/automation/schemas";
import { createRule } from "@/modules/automation/service";
import { getTicketMailInfo } from "@/modules/mail/compose";
import { DEFAULT_ACKNOWLEDGEMENT_HTML } from "@/modules/mail/acknowledgement";
import { getMailSettings, updateMailSettings } from "@/modules/mail/admin";
import { syncMailbox } from "@/modules/mail/inbound";
import { setOutboundSleep } from "@/modules/mail/outbound";
import { assignMailSchema } from "@/modules/mail/schemas";
import { assignMailMessage, getMailMessage, listTriageMessages } from "@/modules/mail/triage";
import { addComment, createTicket, getTicket, getTimeline } from "@/modules/tickets/service";
import { deleteTicket, purgeTicket } from "@/modules/tickets/trash";
import { dispatchOutbox } from "@/worker/jobs";
import type { FakeGraph } from "../support/fake-graph";
import { seedFixtures, type Fixtures } from "./helpers";
import { createMailbox, mailMessages, notificationsOf, PNG, publicReply, startFakeGraph, stopFakeGraph, ticketInput } from "./mail-helpers";

/**
 * Von Mitarbeitern an das Postfach weitergeleitete E-Mails (docs/MAIL.md, Abschnitt 6.11): Zuordnung zum
 * ursprünglichen Absender – nur bei bestätigtem Absender.
 */

let fake: FakeGraph;
let f: Fixtures;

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
  await prisma.organization.update({ where: { id: f.orgB.id }, data: { domains: ["beta.example"] } });
  fake.messages.clear();
  fake.sent.length = 0;
  fake.clearFailures();
  fake.forbidden = false;
  fake.resetLog();
  await createMailbox(fake);
});

const sync = async () => {
  const result = await syncMailbox();
  expect(result.state, result.error).toBe("ok");
  return result.counts;
};

/** Im Mandanten angemeldet gesendet (so stempelt Exchange Online interne E-Mails). */
const INTERNAL = { "X-MS-Exchange-Organization-AuthAs": "Internal", "X-MS-Exchange-Organization-AuthSource": "AM0PR01MB1234.eurprd01.prod.exchangelabs.com" };
/** Gefälscht: von außen, DMARC gescheitert – mit selbst mitgeschickter „pass“-Zeile. */
const SPOOFED = {
  "X-MS-Exchange-Organization-AuthAs": "Anonymous",
  "Authentication-Results": "spf=fail smtp.mailfrom=evil.example; dkim=none (message not signed) header.d=none;dmarc=fail action=quarantine header.from=test.local;compauth=fail reason=000",
};

/** Weiterleitung aus Outlook (Desktop, deutsch). */
function outlookForward(input: { cover?: string; from: string; sentAt?: string; subject: string; body: string }) {
  return (
    `<div class="WordSection1">${input.cover ? `<p class="MsoNormal">${input.cover}</p>` : ""}<p class="MsoNormal">&nbsp;</p>` +
    `<div style="border:none;border-top:solid #E1E1E1 1.0pt;padding:3.0pt 0cm 0cm 0cm"><p class="MsoNormal"><b>Von:</b> ${input.from} <br><b>Gesendet:</b> ${input.sentAt ?? "Montag, 20. Oktober 2026 10:15"}<br><b>An:</b> Ben Agent &lt;agent@test.local&gt;<br><b>Betreff:</b> ${input.subject}</p></div>` +
    `<p class="MsoNormal">&nbsp;</p>${input.body}</div>`
  );
}

function deliverForward(input: { staff?: string; headers?: Record<string, string>; subject?: string; cover?: string; from?: string; originalSubject?: string; body?: string; attachments?: Parameters<FakeGraph["deliver"]>[0]["attachments"] }) {
  return fake.deliver({
    from: { address: input.staff ?? "Agent@Test.local", name: "Ben Agent" },
    cc: ["kollegin@test.local"],
    subject: input.subject ?? "WG: Lieferschein druckt nicht",
    headers: input.headers ?? INTERNAL,
    html: outlookForward({
      cover: input.cover ?? "Hallo Support, bitte als Ticket aufnehmen. Gruß Ben",
      from: input.from ?? "Anna Albrecht &lt;anna@alpha.example&gt;",
      subject: input.originalSubject ?? "Lieferschein druckt nicht",
      body: input.body ?? "<p>Guten Tag,</p><p>seit dem Update druckt der Lieferschein nicht mehr.</p>",
    }),
    attachments: input.attachments,
  });
}

describe("Weiterleitung eines Mitarbeiters mit bestätigtem Absender", () => {
  it("legt das Ticket für den ursprünglichen Absender an: Kundennachricht mit Anhängen, eigener Text als interne Notiz, keine Bestätigung", async () => {
    // Auch mit eingeschalteter Eingangsbestätigung: Für Weiterleitungen gilt ein eigener Schalter (Standard: aus).
    await updateMailSettings(f.adminCtx, { acknowledgementEnabled: true, acknowledgementHtml: DEFAULT_ACKNOWLEDGEMENT_HTML });
    expect((await getMailSettings(f.adminCtx)).acknowledgement.staffForwards).toBe(false);
    const mail = deliverForward({ attachments: [{ name: "fehler.png", data: PNG, contentType: "image/png" }] });
    expect(await sync()).toMatchObject({ tickets: 1, unassigned: 0 });

    const [row] = await mailMessages();
    expect(row).toMatchObject({ status: "PROCESSED", fromAddress: "agent@test.local", staffForward: true, organizationId: f.orgA.id });
    expect(row!.forwardOrigin).toMatchObject({ staff: { id: f.agent.id, name: "Ben Agent" }, from: { address: "anna@alpha.example", name: "Anna Albrecht" }, sentAt: "Montag, 20. Oktober 2026 10:15", subject: "Lieferschein druckt nicht", verified: true });

    const ticket = await getTicket(f.adminCtx, row!.ticketId!);
    expect(ticket).toMatchObject({ subject: "Lieferschein druckt nicht", channel: "EMAIL", status: "NEW", ccEmails: [] });
    expect(ticket.contact?.id).toBe(f.contactA.id);
    expect(ticket.createdBy?.id).toBe(f.agent.id);
    expect(ticket.description).toBe("Guten Tag,\nseit dem Update druckt der Lieferschein nicht mehr.");

    const { comments, events } = await getTimeline(f.adminCtx, ticket.id);
    expect(comments).toHaveLength(2);
    const [customer, note] = comments;
    expect(customer).toMatchObject({ visibility: "PUBLIC", authorType: "CONTACT", authorName: "Anna Albrecht" });
    expect(customer!.bodyHtml).toContain("seit dem Update druckt");
    expect(customer!.bodyHtml).not.toMatch(/Gesendet:|Hallo Support|agent@test\.local/);
    expect(customer!.attachments.map((a) => a.fileName)).toEqual(["fehler.png"]);
    expect(customer!.mail).toMatchObject({ direction: "INBOUND", from: { address: "anna@alpha.example", name: "Anna Albrecht" }, forwardedBy: { staffName: "Ben Agent", originalSentAt: "Montag, 20. Oktober 2026 10:15" } });
    expect(note).toMatchObject({ visibility: "INTERNAL", authorType: "AGENT", authorUserId: f.agent.id, authorName: "Ben Agent", mail: null, attachments: [] });
    expect(note!.bodyHtml).toContain("bitte als Ticket aufnehmen");
    expect(note!.createdAt.getTime()).toBeGreaterThan(customer!.createdAt.getTime());
    expect(events.find((e) => e.action === "ticket.create")).toMatchObject({ actorType: "USER", actorName: "Ben Agent" });

    // Protokoll: Übernahme mit ursprünglichem Absender und Prüfergebnis.
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "mail.forward_import", entityId: row!.id } });
    expect(audit).toMatchObject({ actorUserId: f.agent.id, ticketId: ticket.id });
    expect(audit.metadata).toMatchObject({ staff: "agent@test.local", originalFrom: "anna@alpha.example", originalSubject: "Lieferschein druckt nicht", coverNote: true, result: "Neues Ticket", verification: expect.stringMatching(/AuthAs: Internal/) });
    // Keine Eingangsbestätigung; Regeln (ticket.created) laufen wie bei jedem neuen Ticket.
    expect(await prisma.mailMessage.count({ where: { direction: "OUTBOUND" } })).toBe(0);
    expect((await prisma.outboxEvent.findMany({ where: { aggregateId: ticket.id } })).map((e) => e.type)).toContain("ticket.created");
    // Benachrichtigt werden die anderen – nicht der Mitarbeiter, der weitergeleitet hat.
    expect(await notificationsOf(f.agent.id)).toHaveLength(0);
    expect(await notificationsOf(f.admin.id)).toMatchObject([{ type: "TICKET_CREATED_BY_EMAIL", body: "Von Anna Albrecht <anna@alpha.example> (weitergeleitet von Ben Agent)" }]);
    expect(fake.messages.get(mail.id)!.isRead).toBe(true);
  });

  it("Antworten aus dem Ticket gehen an den ursprünglichen Absender – nie an den Mitarbeiter, ohne ihn in CC und ohne an seine Weiterleitung anzuknüpfen", async () => {
    deliverForward({});
    await sync();
    const [row] = await mailMessages();
    const info = await getTicketMailInfo(f.agentCtx, row!.ticketId!);
    expect(info.defaultTo).toEqual([{ address: "anna@alpha.example", name: "Anna Albrecht" }]);
    expect(info.ccEmails).toEqual([]);
    expect(info.suggestions.map((s) => s.address)).not.toContain("agent@test.local");
    expect(info.suggestions.map((s) => s.address)).not.toContain("kollegin@test.local");

    await addComment(f.agentCtx, row!.ticketId!, publicReply("Wir kümmern uns darum.", { to: info.defaultTo.map((t) => t.address) }));
    expect((await dispatchOutbox()).failed).toBe(0);
    expect(fake.sent).toHaveLength(1);
    const sent = fake.sent[0]!;
    expect(sent.to).toEqual(["anna@alpha.example"]);
    expect(sent.cc).toEqual([]);
    // Neue Nachricht statt Antwort auf die Weiterleitung des Mitarbeiters.
    expect(sent.replyToId).toBeNull();
    expect(sent.subject).toMatch(/^AW: Lieferschein druckt nicht \[SD-\d+\]$/);
  });

  it("sendet die Eingangsbestätigung an den ursprünglichen Absender, wenn ein Administrator das für Weiterleitungen einschaltet", async () => {
    await updateMailSettings(f.adminCtx, { acknowledgementEnabled: true, acknowledgementHtml: DEFAULT_ACKNOWLEDGEMENT_HTML, acknowledgeStaffForwards: true });
    expect((await getMailSettings(f.adminCtx)).acknowledgement.staffForwards).toBe(true);
    expect(await prisma.auditLog.findFirst({ where: { action: "mail.settings_update" }, orderBy: { at: "desc" } })).toMatchObject({ metadata: expect.objectContaining({ acknowledgeStaffForwards: true }) });
    deliverForward({});
    await sync();
    const ack = await prisma.mailMessage.findFirstOrThrow({ where: { direction: "OUTBOUND", isAcknowledgement: true } });
    expect(ack.toRecipients).toEqual([{ address: "anna@alpha.example", name: "Anna Albrecht" }]);
    // Im Verlauf: Kundennachricht, interne Notiz, Bestätigung.
    const { comments } = await getTimeline(f.adminCtx, ack.ticketId!);
    expect(comments.map((c) => c.authorType)).toEqual(["CONTACT", "AGENT", "SYSTEM"]);
  });

  it("ordnet über die Kundendomain zu und legt den Ansprechpartner an; DMARC genügt als Bestätigung; ohne eigenen Text keine Notiz", async () => {
    deliverForward({
      headers: { "Authentication-Results": "spf=pass smtp.mailfrom=test.local; dkim=pass header.d=test.local;dmarc=pass action=none header.from=test.local;compauth=pass reason=100", "X-MS-Exchange-Organization-AuthAs": "Anonymous" },
      subject: "Fwd: Zollschnittstelle",
      cover: "",
      from: "Neumann, Bert &lt;bert.neumann@beta.example&gt;",
      originalSubject: "Zollschnittstelle",
      body: "<p>Die Zollschnittstelle meldet Fehler 500.</p>",
    });
    await sync();
    const contact = await prisma.contact.findFirstOrThrow({ where: { email: "bert.neumann@beta.example" } });
    expect(contact).toMatchObject({ organizationId: f.orgB.id, firstName: "Bert", lastName: "Neumann" });
    expect(await prisma.auditLog.findFirstOrThrow({ where: { action: "contact.create", entityId: contact.id } })).toMatchObject({ actorUserId: f.agent.id, metadata: expect.objectContaining({ source: "E-Mail (weitergeleitet)" }) });
    const [row] = await mailMessages();
    const { comments } = await getTimeline(f.adminCtx, row!.ticketId!);
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({ authorType: "CONTACT", authorName: "Bert Neumann" });
  });

  it("Kennung eines Tickets im Betreff: Kundennachricht im Ticket des Kunden, sonst interne Notiz", async () => {
    const own = await createTicket(f.agentCtx, ticketInput(f));
    const other = await createTicket(f.agentCtx, ticketInput(f, { organizationId: f.orgB.id, contactId: f.contactB.id, subject: "Zollschnittstelle" }));

    deliverForward({ subject: `WG: AW: Lieferscheindruck verschoben [SD-${own.number}]`, originalSubject: `AW: Lieferscheindruck verschoben [SD-${own.number}]`, body: "<p>Immer noch kaputt.</p>" });
    expect(await sync()).toMatchObject({ tickets: 0, replies: 1 });
    const ownTimeline = await getTimeline(f.adminCtx, own.id);
    expect(ownTimeline.comments.map((c) => [c.authorType, c.visibility])).toEqual([
      ["CONTACT", "PUBLIC"],
      ["CONTACT", "PUBLIC"],
      ["AGENT", "INTERNAL"],
    ]);
    expect(ownTimeline.comments[1]!.bodyHtml).toContain("Immer noch kaputt.");
    expect(ownTimeline.comments[1]!.authorName).toBe("Anna Albrecht");
    expect((await getTicket(f.adminCtx, own.id)).lastCustomerMessageAt).not.toBeNull();

    // Anna gehört nicht zum Kunden von „other“: ganze Weiterleitung als interne Notiz des Mitarbeiters, keine Kundennachricht.
    deliverForward({ subject: `WG: Zollschnittstelle [SD-${other.number}]`, body: "<p>Bei uns auch.</p>" });
    expect(await sync()).toMatchObject({ tickets: 0, replies: 1 });
    const otherTimeline = await getTimeline(f.adminCtx, other.id);
    expect(otherTimeline.comments).toHaveLength(2);
    expect(otherTimeline.comments[1]).toMatchObject({ visibility: "INTERNAL", authorType: "AGENT", authorUserId: f.agent.id });
    expect(otherTimeline.comments[1]!.bodyHtml).toContain("Bei uns auch.");
    expect(otherTimeline.comments[1]!.bodyHtml).toContain("anna@alpha.example");
    expect(await prisma.contact.count({ where: { organizationId: f.orgB.id, email: "anna@alpha.example" } })).toBe(0);
    expect(await prisma.auditLog.findFirst({ where: { action: "mail.forward_import", ticketId: other.id } })).toMatchObject({ metadata: expect.objectContaining({ result: "Interne Notiz" }) });
  });
  it("Regeln „Ticket erstellt“ wirken wie bei jedem Ticket aus einer E-Mail (Kanal, Ansprechpartner, Nachrichtentext)", async () => {
    await createRule(
      f.adminCtx,
      ruleSchema.parse({
        isActive: true,
        name: "Druckprobleme",
        trigger: "TICKET_CREATED",
        conditions: { all: [{ field: "channel", op: "in", values: ["EMAIL"] }, { field: "contactEmail", op: "domain_any", values: ["alpha.example"] }, { field: "text", op: "contains_any", values: ["druckt"] }] },
        actions: [{ type: "SET_PRIORITY", priority: "HIGH" }],
      }),
    );
    deliverForward({});
    await sync();
    for (let i = 0; i < 5; i++) if ((await dispatchOutbox()).processed === 0) break;
    const [row] = await mailMessages();
    expect((await getTicket(f.adminCtx, row!.ticketId!)).priority).toBe("HIGH");
  });
  it("endgültiges Löschen des Tickets entfernt auch die Angaben zur Weiterleitung", async () => {
    deliverForward({});
    await sync();
    const [row] = await mailMessages();
    await deleteTicket(f.adminCtx, row!.ticketId!);
    await purgeTicket(f.adminCtx, row!.ticketId!);
    expect(await prisma.mailMessage.findUniqueOrThrow({ where: { id: row!.id } })).toMatchObject({ forwardOrigin: null, subject: "", fromAddress: "agent@test.local" });
  });
});

describe("Weiterleitung, deren ursprünglicher Absender keinem Kunden zugeordnet ist", () => {
  it("landet unter „Nicht zugeordnet“ mit dem erkannten Absender als Vorschlag; die Zuordnung übernimmt ihn", async () => {
    const gamma = await prisma.organization.create({ data: { name: "Gamma GmbH", customerNumber: "K10003" } });
    deliverForward({ from: "Carla Neu &lt;carla@gamma.example&gt;", originalSubject: "Angebot", subject: "WG: Angebot", body: "<p>Bitte um ein Angebot.</p>", attachments: [{ name: "anfrage.pdf", data: Buffer.from("%PDF-1.4 test"), contentType: "application/pdf" }] });
    expect(await sync()).toMatchObject({ unassigned: 1 });
    const [row] = await mailMessages();
    expect(row).toMatchObject({ status: "UNASSIGNED", staffForward: true, fromAddress: "agent@test.local" });
    expect(row!.statusReason).toBe("Von Ben Agent weitergeleitete E-Mail von carla@gamma.example: Der Absender ist keinem Kunden zugeordnet.");

    const list = await listTriageMessages(f.adminCtx, { status: "UNASSIGNED", limit: 10 });
    expect(list.items[0]).toMatchObject({ from: { address: "agent@test.local" }, originalFrom: { address: "carla@gamma.example", name: "Carla Neu" } });
    const detail = await getMailMessage(f.adminCtx, row!.id);
    expect(detail.forwardOrigin).toMatchObject({ staffName: "Ben Agent", from: { address: "carla@gamma.example" }, subject: "Angebot", verified: true, assignable: true });
    expect(detail.suggestions).toMatchObject({ senderDomain: "gamma.example", senderDomainIsPublic: false, organizations: [] });

    const result = await assignMailMessage(f.adminCtx, row!.id, assignMailSchema.parse({ organizationId: gamma.id, newContact: { firstName: "Carla", lastName: "Neu" }, addDomain: true }));
    expect(result.createdTicket).toBe(true);
    const contact = await prisma.contact.findFirstOrThrow({ where: { organizationId: gamma.id } });
    expect(contact.email).toBe("carla@gamma.example");
    expect((await prisma.organization.findUniqueOrThrow({ where: { id: gamma.id } })).domains).toEqual(["gamma.example"]);
    const ticket = await getTicket(f.adminCtx, result.ticketId);
    expect(ticket).toMatchObject({ subject: "Angebot", ccEmails: [] });
    expect(ticket.contact?.id).toBe(contact.id);
    const { comments } = await getTimeline(f.adminCtx, ticket.id);
    expect(comments.map((c) => [c.authorType, c.visibility, c.authorUserId])).toEqual([
      ["CONTACT", "PUBLIC", null],
      ["AGENT", "INTERNAL", f.agent.id],
    ]);
    expect(comments[0]!.attachments.map((a) => a.fileName)).toEqual(["anfrage.pdf"]);
    expect(await prisma.auditLog.findFirst({ where: { action: "mail.assign", entityId: row!.id } })).toMatchObject({ metadata: expect.objectContaining({ from: "carla@gamma.example", forwardedBy: "agent@test.local" }) });
    expect(await prisma.mailMessage.count({ where: { direction: "OUTBOUND" } })).toBe(0);
  });

  it("ein auf Kunden beschränkter Mitarbeiter legt keine Tickets für fremde Kunden an", async () => {
    deliverForward({ staff: "restricted@test.local", from: "Bernd Bauer &lt;bernd@beta.example&gt;" });
    expect(await sync()).toMatchObject({ unassigned: 1, tickets: 0 });
    const [row] = await mailMessages();
    expect(row!.statusReason).toMatch(/Rita Restricted hat keinen Zugriff auf den Kunden/);
    expect((await getMailMessage(f.adminCtx, row!.id)).suggestions?.organizations.map((o) => o.id)).toEqual([f.orgB.id]);
  });
});

describe("Keine Sonderbehandlung", () => {
  it("für Weiterleitungen von Absendern, die keine Mitarbeiter sind", async () => {
    // Anna (Kundin) leitet die E-Mail einer Kollegin weiter: gewöhnliches Ticket für Anna, ganze E-Mail als Text.
    deliverForward({ staff: "anna@alpha.example", from: "Erika &lt;erika@beta.example&gt;" });
    expect(await sync()).toMatchObject({ tickets: 1 });
    const [row] = await mailMessages();
    expect(row).toMatchObject({ staffForward: false, forwardOrigin: null });
    const ticket = await getTicket(f.adminCtx, row!.ticketId!);
    expect(ticket.contact?.id).toBe(f.contactA.id);
    expect(ticket.organization.id).toBe(f.orgA.id);
    const { comments } = await getTimeline(f.adminCtx, ticket.id);
    expect(comments).toHaveLength(1);
    expect(comments[0]!.bodyHtml).toContain("bitte als Ticket aufnehmen");
    expect(comments[0]!.bodyHtml).toContain("erika@beta.example");
  });

  it("für gefälschte Mitarbeiter-Absender: kein Ticket im Namen des Kunden, Hinweis unter „Nicht zugeordnet“", async () => {
    deliverForward({ headers: SPOOFED });
    deliverForward({ headers: {} });
    expect(await sync()).toMatchObject({ unassigned: 2, tickets: 0 });
    expect(await prisma.ticket.count()).toBe(0);
    for (const row of await mailMessages()) {
      expect(row).toMatchObject({ status: "UNASSIGNED", staffForward: false });
      expect(row.statusReason).toMatch(/Weitergeleitet von Ben Agent; der ursprüngliche Absender wurde nicht übernommen: Absender nicht bestätigt/);
      expect(row.forwardOrigin).toMatchObject({ verified: false, from: { address: "anna@alpha.example" } });
      // In der Zuordnung: nur ein Hinweis; Vorschläge und Zuordnung gelten dem tatsächlichen Absender.
      const detail = await getMailMessage(f.adminCtx, row.id);
      expect(detail.forwardOrigin).toMatchObject({ verified: false, assignable: false });
      expect(detail.suggestions?.senderDomain).toBe("test.local");
    }
    const [spoofed] = await mailMessages();
    expect(spoofed!.statusReason).toMatch(/dmarc=fail/);
    const result = await assignMailMessage(f.adminCtx, spoofed!.id, assignMailSchema.parse({ organizationId: f.orgA.id }));
    const { comments } = await getTimeline(f.adminCtx, result.ticketId);
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({ authorType: "CONTACT", authorName: "Ben Agent" });
    expect((await getTicket(f.adminCtx, result.ticketId)).contact).toBeNull();
    expect(await prisma.auditLog.count({ where: { action: "mail.forward_import" } })).toBe(0);
  });

  it("für Antworten eines Mitarbeiters mit zitiertem Verlauf (kein Weiterleitungspräfix) und für Mitarbeiter-Absender im Kopfblock", async () => {
    deliverForward({ subject: "AW: Lieferschein druckt nicht" });
    deliverForward({ from: "Ada Admin &lt;admin@test.local&gt;" });
    expect(await sync()).toMatchObject({ unassigned: 2, tickets: 0 });
    const [reply, colleague] = await mailMessages();
    expect(reply).toMatchObject({ staffForward: false, forwardOrigin: null, statusReason: "Der Absender ist keinem Kunden zugeordnet." });
    expect(colleague).toMatchObject({ staffForward: false });
    expect(colleague!.statusReason).toMatch(/stammt von einem Mitarbeiter/);
  });
});
