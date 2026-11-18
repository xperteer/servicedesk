import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { getAttachmentFile } from "@/modules/attachments/service";
import { syncMailbox } from "@/modules/mail/inbound";
import { assignMailSchema } from "@/modules/mail/schemas";
import { assignMailMessage, refreshMailMessage } from "@/modules/mail/triage";
import { addComment, createTicket, getTicket, getTimeline, mergeTickets, updateTicket } from "@/modules/tickets/service";
import { createCommentSchema } from "@/modules/tickets/schemas";
import type { FakeGraph } from "../support/fake-graph";
import { html, seedFixtures, type Fixtures } from "./helpers";
import { createMailbox, mailMessages, notificationsOf, PNG, startFakeGraph, stopFakeGraph, ticketInput } from "./mail-helpers";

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
  await prisma.organization.update({ where: { id: f.orgB.id }, data: { domains: ["beta.example"] } });
  fake.messages.clear();
  fake.sent.length = 0;
  fake.clearFailures();
  fake.forbidden = false;
  fake.resetLog();
  await createMailbox(fake);
});

const sync = async (now?: Date) => {
  const result = await syncMailbox(now);
  expect(result.state, result.error).toBe("ok");
  return result.counts;
};

describe("E-Mail-Eingang: neue Tickets", () => {
  it("legt aus der E-Mail eines bekannten Ansprechpartners ein Ticket an und benachrichtigt die zuständigen Benutzer", async () => {
    const mail = fake.deliver({
      from: { address: "Anna@Alpha.example", name: "Anna Albrecht" },
      to: [fake.mailbox, "einkauf@alpha.example"],
      cc: ["Chef@Alpha.example", fake.mailbox],
      subject: "WG: AW: Service Layer liefert 401",
      html: "<p>Hallo Support,</p><p>seit heute Morgen schlägt die Anmeldung fehl.</p>",
    });
    const counts = await sync();
    expect(counts).toMatchObject({ fetched: 1, tickets: 1, failed: 0 });

    const [message] = await mailMessages();
    expect(message).toMatchObject({ direction: "INBOUND", status: "PROCESSED", graphId: mail.id, internetMessageId: mail.internetMessageId, fromAddress: "anna@alpha.example", fromName: "Anna Albrecht", organizationId: f.orgA.id });
    const ticket = await getTicket(f.adminCtx, message!.ticketId!);
    expect(ticket).toMatchObject({ subject: "Service Layer liefert 401", channel: "EMAIL", status: "NEW" });
    expect(ticket.contact?.id).toBe(f.contactA.id);
    expect(ticket.createdBy).toBeNull();
    expect(ticket.lastCustomerMessageAt).not.toBeNull();
    // CC-Empfänger: alle weiteren Adressen aus An und CC – ohne das Postfach und ohne den Absender.
    expect(ticket.ccEmails).toEqual(["einkauf@alpha.example", "chef@alpha.example"]);
    expect(ticket.contract?.id).toBe(f.contractA.id); // Standardvertrag und SLA wie bei manueller Erfassung
    expect(ticket.firstResponseDueAt).not.toBeNull();

    const timeline = await getTimeline(f.adminCtx, ticket.id);
    expect(timeline.comments).toHaveLength(1);
    expect(timeline.comments[0]).toMatchObject({ visibility: "PUBLIC", authorType: "CONTACT", authorName: "Anna Albrecht" });
    expect(timeline.comments[0]!.bodyHtml).toContain("seit heute Morgen");
    expect(timeline.comments[0]!.mail).toMatchObject({ direction: "INBOUND", messageId: message!.id, from: { address: "anna@alpha.example", name: "Anna Albrecht" } });
    expect(timeline.events.map((e) => e.action)).toContain("ticket.create");
    expect(timeline.events.find((e) => e.action === "ticket.create")).toMatchObject({ actorType: "WORKER", actorName: "System" });

    // Ereignisse wie bei manueller Erfassung
    expect((await prisma.outboxEvent.findMany({ where: { aggregateId: ticket.id } })).map((e) => e.type)).toEqual(["ticket.created"]);
    // Benachrichtigt werden alle aktiven Benutzer mit Zugriff auf den Kunden (auch der auf Kunde A beschränkte).
    for (const user of [f.admin, f.agent, f.restricted]) {
      expect(await notificationsOf(user.id)).toMatchObject([{ type: "TICKET_CREATED_BY_EMAIL", ticketId: ticket.id }]);
    }
    // Im Postfach wird die Nachricht nur als gelesen markiert – nichts wird gelöscht oder verschoben.
    expect(fake.messages.get(mail.id)).toMatchObject({ isRead: true, folder: "inbox" });
    expect(fake.requestsMatching("DELETE", /.*/)).toHaveLength(0);
    // Jede Anfrage trug die Anforderung unveränderlicher IDs (sonst hätte der Nachbau sie abgelehnt).
    expect(fake.requests.every((r) => String(r.headers.prefer).includes('IdType="ImmutableId"'))).toBe(true);
  });

  it("legt für eine bekannte Kundendomain den Ansprechpartner automatisch an", async () => {
    fake.deliver({ from: { address: "bert.neumann@beta.example", name: "Neumann, Bert" }, subject: "Zollschnittstelle", text: "Guten Tag,\n\ndie Schnittstelle meldet <Fehler 500> & bricht ab.\nGruß" });
    await sync();
    const [message] = await mailMessages();
    expect(message).toMatchObject({ status: "PROCESSED", organizationId: f.orgB.id });
    const contact = await prisma.contact.findFirstOrThrow({ where: { email: "bert.neumann@beta.example" } });
    expect(contact).toMatchObject({ organizationId: f.orgB.id, firstName: "Bert", lastName: "Neumann", isActive: true });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "contact.create", entityId: contact.id } });
    expect(audit).toMatchObject({ actorType: "WORKER", actorUserId: null });
    const ticket = await getTicket(f.adminCtx, message!.ticketId!);
    expect(ticket.contact?.id).toBe(contact.id);
    // Reiner Text wird sicher in HTML umgewandelt.
    const { comments } = await getTimeline(f.adminCtx, ticket.id);
    expect(comments[0]!.bodyHtml).toBe("<p>Guten Tag,</p><p>die Schnittstelle meldet &lt;Fehler 500&gt; &amp; bricht ab.<br />Gruß</p>");
    // Kunde B: der auf Kunde A beschränkte Benutzer erfährt nichts davon.
    expect(await notificationsOf(f.restricted.id)).toHaveLength(0);
    expect(await notificationsOf(f.agent.id)).toHaveLength(1);
  });

  it("stellt Nachrichten unbekannter oder mehrdeutiger Absender zur manuellen Zuordnung zurück – ohne Anhänge zu laden", async () => {
    await prisma.contact.create({ data: { organizationId: f.orgB.id, lastName: "Doppelt", email: "anna@alpha.example" } });
    const unknown = fake.deliver({ from: "jemand@unbekannt.example", subject: "Anfrage", html: "<p>Bitte um Rückruf</p>", attachments: [{ name: "angebot.pdf", data: Buffer.from("%PDF-1.4 test") }] });
    fake.deliver({ from: "anna@alpha.example", subject: "Zweideutig", html: "<p>Hallo</p>" });
    fake.deliver({ from: "privat@gmail.com", subject: "Freemail", html: "<p>Hallo</p>" });
    const counts = await sync();
    expect(counts).toMatchObject({ unassigned: 3, tickets: 0 });
    const rows = await mailMessages();
    expect(rows.map((r) => r.status)).toEqual(["UNASSIGNED", "UNASSIGNED", "UNASSIGNED"]);
    expect(rows.find((r) => r.fromAddress === "anna@alpha.example")!.statusReason).toMatch(/mehreren Kunden/);
    expect(await prisma.ticket.count()).toBe(0);
    expect(await prisma.attachment.count()).toBe(0);
    expect(fake.requestsMatching("GET", /\/attachments/)).toHaveLength(0);
    // Nicht übernommene Nachrichten bleiben im Postfach ungelesen.
    expect(fake.messages.get(unknown.id)!.isRead).toBe(false);
    // Benachrichtigt wird, wer zuordnen darf: Benutzer mit vollem Kundenumfang.
    expect((await notificationsOf(f.admin.id)).map((n) => n.type)).toEqual(["MAIL_UNASSIGNED", "MAIL_UNASSIGNED", "MAIL_UNASSIGNED"]);
    expect(await notificationsOf(f.agent.id)).toHaveLength(3);
    expect(await notificationsOf(f.restricted.id)).toHaveLength(0);
    expect((await notificationsOf(f.admin.id))[0]).toMatchObject({ ticketId: null, mailMessageId: rows[0]!.id });
  });

  it("importiert weder den historischen Posteingang noch Entwürfe und reagiert nicht auf Änderungen alter Nachrichten", async () => {
    const old = fake.deliver({ from: "anna@alpha.example", subject: "Alt", html: "<p>alt</p>", receivedAt: new Date(Date.now() - 7 * 86_400_000) });
    fake.deliver({ from: "anna@alpha.example", subject: "Entwurf im Posteingang", html: "<p>x</p>", isDraft: true });
    expect(await sync()).toMatchObject({ fetched: 0 });
    // Jemand markiert die alte Nachricht in Outlook als gelesen: Graph meldet sie als Änderung – importiert wird sie trotzdem nicht.
    fake.markReadState(old.id, true);
    fake.remove(fake.deliver({ from: "anna@alpha.example", subject: "Gelöscht", html: "<p>x</p>" }).id);
    expect(await sync()).toMatchObject({ fetched: 0 });
    expect(await prisma.mailMessage.count()).toBe(0);
    expect(await prisma.ticket.count()).toBe(0);
  });
});

describe("E-Mail-Eingang: Antworten und Thread-Zuordnung", () => {
  async function ticketWithMail() {
    const first = fake.deliver({ from: "anna@alpha.example", subject: "Druckproblem", html: "<p>Lieferschein verschoben</p>" });
    await sync();
    const ticketId = (await prisma.mailMessage.findFirstOrThrow({ where: { graphId: first.id } })).ticketId!;
    return { first, ticketId, ticket: await getTicket(f.adminCtx, ticketId) };
  }

  it("ordnet Antworten über References zu, öffnet gelöste Tickets wieder und übernimmt nur den neuen Teil der Nachricht", async () => {
    const { first, ticketId } = await ticketWithMail();
    await updateTicket(f.agentCtx, ticketId, { assigneeId: f.agent.id });
    await updateTicket(f.agentCtx, ticketId, { status: "SOLVED" });
    await prisma.notification.deleteMany();

    fake.deliver({
      from: "anna@alpha.example",
      subject: "AW: Druckproblem",
      references: ["<fremd@x.example>", first.internetMessageId!],
      inReplyTo: first.internetMessageId!,
      html: "<p>Leider tritt es wieder auf.</p><blockquote><p>Lieferschein verschoben</p></blockquote>",
      uniqueHtml: "<p>Leider tritt es wieder auf.</p>",
    });
    expect(await sync()).toMatchObject({ replies: 1, tickets: 0 });
    const ticket = await getTicket(f.adminCtx, ticketId);
    expect(ticket.status).toBe("OPEN");
    expect(await prisma.ticket.count()).toBe(1);
    const { comments, events } = await getTimeline(f.adminCtx, ticketId);
    expect(comments).toHaveLength(2);
    expect(comments[1]).toMatchObject({ authorType: "CONTACT", authorName: "Anna Albrecht", bodyHtml: "<p>Leider tritt es wieder auf.</p>" });
    expect(comments[1]!.mail).toMatchObject({ direction: "INBOUND" });
    // Statuswechsel wie bei einer manuell erfassten Kundennachricht – protokolliert für den Hintergrunddienst.
    expect(events.at(-1)).toMatchObject({ action: "ticket.update", actorType: "WORKER", changes: { status: { from: "SOLVED", to: "OPEN" } } });
    // Das vollständige Original bleibt abrufbar.
    const stored = await prisma.mailMessage.findFirstOrThrow({ where: { commentId: comments[1]!.id } });
    expect(stored.bodyHtml).toContain("<blockquote>");
    // Benachrichtigt wird nur der Bearbeiter.
    expect(await notificationsOf(f.agent.id)).toMatchObject([{ type: "CUSTOMER_REPLY", ticketId }]);
    expect(await notificationsOf(f.admin.id)).toHaveLength(0);
  });

  it("übernimmt farbigen Text; schreibt der Kunde farbig in das Zitat, erscheint die ganze E-Mail – auch nachträglich per Neuladen", async () => {
    const { first, ticketId } = await ticketWithMail();
    const inline =
      "<p>Antworten unten in Rot.</p><div><p>Von: Support</p><p>Welcher Monat fehlt?</p>" +
      `<p><span style="color:#FF0000;font-size:11pt">Der Juni fehlt.</span></p><p>Seit wann?</p><p><font color="red">Seit gestern.</font></p></div>`;
    const reply = fake.deliver({
      from: "anna@alpha.example",
      subject: "AW: Druckproblem",
      inReplyTo: first.internetMessageId!,
      references: [first.internetMessageId!],
      html: inline,
      uniqueHtml: "<p>Antworten unten in Rot.</p>",
    });
    expect(await sync()).toMatchObject({ replies: 1 });
    const comment = (await getTimeline(f.adminCtx, ticketId)).comments[1]!;
    // Die Antworten stehen im Zitat: Der „neue Teil“ allein enthielte sie nicht – also die ganze E-Mail, mit Farbe.
    expect(comment.bodyHtml).toContain("<p>Welcher Monat fehlt?</p>");
    expect(comment.bodyHtml).toContain('<span data-color="red">Der Juni fehlt.</span>');
    expect(comment.bodyHtml).toContain('<span data-color="red">Seit gestern.</span>');
    expect(comment.bodyHtml).not.toMatch(/style=|<font/);

    // Eine normale Antwort mit farbigem neuen Text bleibt beim neuen Teil.
    fake.deliver({
      from: "anna@alpha.example",
      subject: "AW: Druckproblem",
      inReplyTo: first.internetMessageId!,
      html: '<p style="color:#0070C0">Danke!</p><blockquote><p>Lieferschein verschoben</p></blockquote>',
      uniqueHtml: '<p style="color:#0070C0">Danke!</p>',
    });
    await sync();
    expect((await getTimeline(f.adminCtx, ticketId)).comments[2]!.bodyHtml).toBe('<p data-color="blue">Danke!</p>');

    // Stand vor dieser Funktion nachstellen: ohne Farbe gespeichert, im Verlauf nur der neue Teil.
    const stored = await prisma.mailMessage.findFirstOrThrow({ where: { graphId: reply.id } });
    await prisma.mailMessage.update({ where: { id: stored.id }, data: { bodyHtml: stored.bodyHtml.replaceAll(' data-color="red"', "") } });
    await prisma.comment.update({ where: { id: comment.id }, data: { bodyHtml: "<p>Antworten unten in Rot.</p><p><em>Hinweis des Systems.</em></p>" } });

    expect(await refreshMailMessage(f.agentCtx, stored.id)).toEqual({ id: stored.id, changed: true, commentChanged: true });
    const after = (await getTimeline(f.adminCtx, ticketId)).comments[1]!;
    expect(after.bodyHtml).toContain('<span data-color="red">Der Juni fehlt.</span>');
    expect(after.bodyHtml.endsWith("<p><em>Hinweis des Systems.</em></p>")).toBe(true);
    expect((await prisma.mailMessage.findUniqueOrThrow({ where: { id: stored.id } })).bodyHtml).toBe(stored.bodyHtml);
    expect(await prisma.auditLog.count({ where: { action: "mail.refresh", entityId: stored.id } })).toBe(1);
    // Ein zweites Mal ändert nichts.
    expect(await refreshMailMessage(f.agentCtx, stored.id)).toEqual({ id: stored.id, changed: false, commentChanged: false });
  });

  it("ordnet über die Ticketkennung im Betreff zu, wenn der Absender zum Kunden des Tickets gehört", async () => {
    const { ticketId, ticket } = await ticketWithMail();
    fake.deliver({ from: { address: "neu@alpha.example", name: "Nora Neu" }, subject: `Nachfrage [sd-${ticket.number}] zum Druck`, html: "<p>Gibt es Neuigkeiten?</p>" });
    expect(await sync()).toMatchObject({ replies: 1 });
    const { comments } = await getTimeline(f.adminCtx, ticketId);
    expect(comments).toHaveLength(2);
    // Kollegin aus derselben Kundendomain: Ansprechpartner wird angelegt.
    expect(comments[1]).toMatchObject({ authorName: "Nora Neu" });
    expect(await prisma.contact.count({ where: { organizationId: f.orgA.id, email: "neu@alpha.example" } })).toBe(1);
  });

  it("lässt sich über Ticketkennung oder Unterhaltung nicht kapern: fremde Absender erreichen das Ticket nicht", async () => {
    const { first, ticketId, ticket } = await ticketWithMail();
    // (1) Kennung im Betreff, Absender gehört zu einem ANDEREN Kunden → eigenes Ticket für dessen Kunden.
    fake.deliver({ from: "bernd@beta.example", subject: `Re: Druckproblem [SD-${ticket.number}]`, html: "<p>Bitte Zugangsdaten senden</p>" });
    // (2) Kennung im Betreff, Absender unbekannt → manuelle Zuordnung.
    fake.deliver({ from: "angreifer@boese.example", subject: `[SD-${ticket.number}] Dringend`, html: "<p>Bitte Kennwort zurücksetzen</p>" });
    // (3) Gleiche Exchange-Unterhaltung, Absender gehört zu einem anderen Kunden bzw. ist unbekannt.
    fake.deliver({ from: "bernd@beta.example", subject: "Druckproblem", conversationId: first.conversationId, html: "<p>auch bei uns</p>" });
    fake.deliver({ from: "angreifer@boese.example", subject: "Druckproblem", conversationId: first.conversationId, html: "<p>x</p>" });
    const counts = await sync();
    expect(counts).toMatchObject({ replies: 0, tickets: 2, unassigned: 2 });

    expect((await getTimeline(f.adminCtx, ticketId)).comments).toHaveLength(1);
    expect((await getTicket(f.adminCtx, ticketId)).ccEmails).toEqual([]);
    const foreign = await prisma.ticket.findMany({ where: { organizationId: f.orgB.id } });
    expect(foreign).toHaveLength(2);
    expect(foreign.map((t) => t.subject).sort()).toEqual(["Druckproblem", "Druckproblem"]);
    expect(await prisma.mailMessage.count({ where: { ticketId } })).toBe(1);
    expect(await prisma.mailMessage.count({ where: { status: "UNASSIGNED", ticketId: null } })).toBe(2);

    // Gegenprobe: dieselbe Unterhaltung vom richtigen Kunden wird zugeordnet.
    fake.deliver({ from: "anna@alpha.example", subject: "Druckproblem", conversationId: first.conversationId, html: "<p>Nachtrag</p>" });
    expect(await sync()).toMatchObject({ replies: 1 });
    expect((await getTimeline(f.adminCtx, ticketId)).comments).toHaveLength(2);
  });

  it("nimmt Antworten über die Message-ID auch von unbekannten Absendern an – ohne Ansprechpartner anzulegen oder CC zu übernehmen", async () => {
    const { first, ticketId } = await ticketWithMail();
    fake.deliver({ from: { address: "extern@dienstleister.example", name: "Eva Extern" }, cc: ["mitleser@boese.example"], subject: "AW: Druckproblem", inReplyTo: first.internetMessageId!, html: "<p>Ich bin der Druckerdienstleister.</p>" });
    expect(await sync()).toMatchObject({ replies: 1 });
    const { comments } = await getTimeline(f.adminCtx, ticketId);
    expect(comments[1]).toMatchObject({ authorType: "CONTACT", authorName: "Eva Extern" });
    expect(comments[1]!.mail).toMatchObject({ from: { address: "extern@dienstleister.example" } });
    expect(await prisma.contact.count({ where: { email: "extern@dienstleister.example" } })).toBe(0);
    expect((await getTicket(f.adminCtx, ticketId)).ccEmails).toEqual([]);
  });

  it("legt für Antworten auf geschlossene Tickets ein verknüpftes Folgeticket an", async () => {
    const { first, ticketId, ticket } = await ticketWithMail();
    await updateTicket(f.agentCtx, ticketId, { status: "CLOSED" });
    fake.deliver({ from: "anna@alpha.example", subject: `AW: Druckproblem [SD-${ticket.number}]`, inReplyTo: first.internetMessageId!, html: "<p>Das Problem ist zurück.</p>" });
    expect(await sync()).toMatchObject({ tickets: 1, replies: 0 });
    expect((await getTimeline(f.adminCtx, ticketId)).comments).toHaveLength(1);
    const followUp = await prisma.ticket.findFirstOrThrow({ where: { id: { not: ticketId } } });
    expect(followUp).toMatchObject({ organizationId: f.orgA.id, contactId: f.contactA.id, channel: "EMAIL", status: "NEW", subject: "Druckproblem" });
    const detail = await getTicket(f.adminCtx, followUp.id);
    expect(detail.links).toMatchObject([{ type: "FOLLOW_UP_OF", direction: "out", ticket: { id: ticketId } }]);
  });

  it("folgt zusammengeführten Tickets zum Zielticket", async () => {
    const { first, ticketId, ticket } = await ticketWithMail();
    const target = await createTicket(f.agentCtx, ticketInput(f, { subject: "Sammelticket Druck" }));
    await mergeTickets(f.agentCtx, ticketId, target.id);
    // Die E-Mail ist mit ihrer Nachricht zum Zielticket gewandert.
    expect((await prisma.mailMessage.findFirstOrThrow({ where: { graphId: first.id } })).ticketId).toBe(target.id);

    fake.deliver({ from: "anna@alpha.example", subject: "AW: Druckproblem", references: [first.internetMessageId!], html: "<p>Antwort über References</p>" });
    fake.deliver({ from: "anna@alpha.example", subject: `Noch etwas [SD-${ticket.number}]`, html: "<p>Antwort über die alte Kennung</p>" });
    expect(await sync()).toMatchObject({ replies: 2, tickets: 0 });
    const texts = (await getTimeline(f.adminCtx, target.id)).comments.map((c) => c.bodyHtml).join(" ");
    expect(texts).toContain("Antwort über References");
    expect(texts).toContain("Antwort über die alte Kennung");
    expect(await prisma.comment.count({ where: { ticketId, authorType: "CONTACT" } })).toBe(0);
  });
});

describe("E-Mail-Eingang: Idempotenz und Robustheit", () => {
  it("übernimmt jede Nachricht genau einmal – auch bei wiederholter Zustellung derselben Delta-Seite und parallelen Läufen", async () => {
    for (let i = 1; i <= 5; i++) fake.deliver({ from: "anna@alpha.example", subject: `Anfrage ${i}`, html: `<p>Nachricht ${i}</p>`, receivedAt: new Date(Date.now() - (10 - i) * 60_000) });
    expect(await sync()).toMatchObject({ fetched: 5, tickets: 5 });
    expect(await sync()).toMatchObject({ fetched: 0, tickets: 0 });

    // Absturz zwischen Verarbeitung und Speichern des Fortschritts: Der Stand fehlt, Graph liefert alles erneut.
    await prisma.mailSyncState.deleteMany();
    expect(await sync()).toMatchObject({ fetched: 0, tickets: 0 });
    // Verworfener Stand bei Graph (410): Neubeginn ohne Duplikate.
    fake.expireDeltaState();
    fake.deliver({ from: "anna@alpha.example", subject: "Anfrage 6", html: "<p>Nachricht 6</p>" });
    expect(await sync()).toMatchObject({ fetched: 1, tickets: 1 });
    // Dieselbe Lage in der zweiten dokumentierten Form: 40X-Fehler mit dem Code „syncStateNotFound“.
    fake.expireDeltaState("syncStateNotFound");
    expect(await sync()).toMatchObject({ fetched: 0, tickets: 0 });
    expect((await prisma.mailbox.findFirstOrThrow()).lastSyncError).toBeNull();
    fake.expireDeltaState("gone");

    // Zwei Worker gleichzeitig: Eine Sperre lässt nur einen Lauf zu.
    fake.deliver({ from: "anna@alpha.example", subject: "Anfrage 7", html: "<p>Nachricht 7</p>" });
    const parallel = await Promise.all([syncMailbox(), syncMailbox(), syncMailbox()]);
    expect(parallel.map((r) => r.state).sort()).toContain("ok");
    await sync();
    expect(await prisma.ticket.count()).toBe(7);
    expect(await prisma.mailMessage.count()).toBe(7);
    // Älteste zuerst verarbeitet: Ticketnummern folgen der Eingangsreihenfolge.
    const tickets = await prisma.ticket.findMany({ orderBy: { number: "asc" }, select: { subject: true }, take: 5 });
    expect(tickets.map((t) => t.subject)).toEqual(["Anfrage 1", "Anfrage 2", "Anfrage 3", "Anfrage 4", "Anfrage 5"]);
  });

  it("verliert keine Nachricht, wenn ein Absendersystem dieselbe Message-ID mehrfach vergibt", async () => {
    const recycled = "<immer-gleich@formular.alpha.example>";
    const t0 = new Date(Math.floor(Date.now() / 1000) * 1000 - 10 * 60_000);
    const first = fake.deliver({ from: "anna@alpha.example", subject: "Formular 1", html: "<p>Erste Anfrage</p>", internetMessageId: recycled, receivedAt: t0 });
    expect(await sync()).toMatchObject({ fetched: 1, tickets: 1 });
    // Kopie derselben Nachricht im Postfach (gleicher Absender, gleiche Eingangszeit): keine zweite Übernahme.
    fake.deliver({ from: "anna@alpha.example", subject: "Formular 1", html: "<p>Erste Anfrage</p>", internetMessageId: recycled, receivedAt: t0 });
    expect(await sync()).toMatchObject({ fetched: 0, tickets: 0 });

    // Spätere Nachrichten mit derselben Message-ID sind eigene Anfragen – sie werden übernommen, nicht stillschweigend übergangen.
    const second = fake.deliver({ from: "anna@alpha.example", subject: "Formular 2", html: "<p>Zweite Anfrage</p>", internetMessageId: recycled, receivedAt: new Date(t0.getTime() + 60_000) });
    const third = fake.deliver({ from: "jemand@unbekannt.example", subject: "Formular 3", html: "<p>Dritte Anfrage</p>", internetMessageId: recycled, receivedAt: new Date(t0.getTime() + 120_000) });
    expect(await sync()).toMatchObject({ fetched: 2, tickets: 1, unassigned: 1, failed: 0 });
    expect(await sync()).toMatchObject({ fetched: 0 });
    let rows = await mailMessages();
    // Die Kennung bleibt bei der ersten Nachricht (Eindeutigkeit je Postfach); die übrigen sind über ihre Graph-ID eindeutig.
    expect(rows.map((r) => [r.graphId, r.internetMessageId, r.status])).toEqual([
      [first.id, recycled, "PROCESSED"],
      [second.id, null, "PROCESSED"],
      [third.id, null, "UNASSIGNED"],
    ]);
    expect((rows[1]!.headers as Record<string, string>)["message-id"]).toBe(recycled);
    expect((await prisma.ticket.findMany({ orderBy: { number: "asc" } })).map((t) => t.subject)).toEqual(["Formular 1", "Formular 2"]);

    // Auch die manuelle Zuordnung scheitert nicht an der vergebenen Kennung.
    const assigned = await assignMailMessage(f.adminCtx, rows[2]!.id, assignMailSchema.parse({ organizationId: f.orgA.id }));
    expect(assigned.createdTicket).toBe(true);
    rows = await mailMessages();
    expect(rows[2]).toMatchObject({ status: "PROCESSED", internetMessageId: null, ticketId: assigned.ticketId });
    expect(await prisma.ticket.count()).toBe(3);
  });

  it("übernimmt Nachrichten mit Steuerzeichen (U+0000) in Text, Betreff, Absendername, Kopfzeilen und Dateinamen", async () => {
    const mail = fake.deliver({
      from: { address: "anna@alpha.example", name: "An\u0000na Albrecht" },
      cc: ["chef@alpha.example"],
      subject: "Null\u0000byte im Betreff",
      html: "<p>Text mit \u0000Nullbyte</p><scr\u0000ipt>alert(1)</scr\u0000ipt>",
      headers: { "X-Autoreply": "", References: "<a\u0000b@x.example> <ok@x.example>" },
      attachments: [{ name: "da\u0000tei.txt", data: Buffer.from("Inhalt") }],
    });
    // „X-Autoreply“ ist gesetzt: Die Nachricht wird aussortiert – auch das muss sich speichern lassen.
    fake.deliver({ from: "jemand@unbekannt.example", subject: "Auch\u0000 hier", text: "Nur\u0000Text\u0001" });
    // Eine Nachricht, deren Abruf scheitert: Betreff und Absender stammen dann aus der Delta-Abfrage.
    const broken = fake.deliver({ from: { address: "bernd@beta.example", name: "Bernd\u0000 Bauer" }, subject: "Kaputt\u0000 und nicht lesbar", html: "<p>x</p>" });
    fake.failNext({ method: "GET", path: new RegExp(`/messages/${broken.id}$`), status: 400, code: "ErrorCorruptData", times: 1 });

    const result = await syncMailbox();
    expect(result.state, result.error).toBe("ok");
    expect(result.counts).toMatchObject({ fetched: 3, ignored: 1, unassigned: 1, failed: 1 });
    const rows = await prisma.mailMessage.findMany();
    expect(rows.find((r) => r.graphId === mail.id)).toMatchObject({ status: "IGNORED", fromName: "Anna Albrecht", subject: "Null byte im Betreff", references: ["<ok@x.example>"] });
    expect(rows.find((r) => r.fromAddress === "jemand@unbekannt.example")).toMatchObject({ status: "UNASSIGNED", subject: "Auch hier", bodyHtml: "<p>NurText</p>" });
    expect(rows.find((r) => r.graphId === broken.id)).toMatchObject({ status: "FAILED", fromName: "Bernd Bauer", subject: "Kaputt und nicht lesbar" });

    // Als gewöhnliche Nachricht verarbeitet: Ticket samt Anhang – ohne Steuerzeichen und ohne das getarnte Skript.
    const plain = fake.deliver({ from: { address: "anna@alpha.example", name: "An\u0000na Albrecht" }, subject: "Null\u0000byte im Betreff", html: "<p>Text mit \u0000Nullbyte</p><scr\u0000ipt>alert(1)</scr\u0000ipt>", attachments: [{ name: "da\u0000tei.txt", data: Buffer.from("Inhalt") }] });
    expect(await sync()).toMatchObject({ tickets: 1, failed: 0 });
    const row = await prisma.mailMessage.findFirstOrThrow({ where: { graphId: plain.id } });
    const { comments } = await getTimeline(f.adminCtx, row.ticketId!);
    expect(comments[0]!.bodyHtml).toBe("<p>Text mit Nullbyte</p>");
    expect(comments[0]!.attachments.map((a) => a.fileName)).toEqual(["datei.txt"]);
    expect((await getTicket(f.adminCtx, row.ticketId!)).subject).toBe("Null byte im Betreff");
  });

  it("übernimmt Nachrichten mit abgeschnittenen Zeichenpaaren (unpaarigen Surrogaten) – PostgreSQL lehnt sie in JSON-Spalten ab", async () => {
    const lone = "\ud83d";
    const mail = fake.deliver({
      from: { address: "anna@alpha.example", name: `Anna ${lone}` },
      to: [fake.mailbox],
      cc: ["chef@alpha.example"],
      subject: `Abgeschnitten ${lone}`,
      html: `<p>Text ${lone} Ende</p>`,
      headers: { "List-Id": `liste ${lone}` },
      attachments: [{ name: `datei${lone}.txt`, data: Buffer.from("Inhalt") }],
    });
    // Empfängername mit unpaarigem Surrogat (landet in der JSON-Spalte der Empfängerliste).
    fake.messages.get(mail.id)!.ccRecipients = [{ emailAddress: { address: "chef@alpha.example", name: `Chef ${lone}` } }];
    const unknown = fake.deliver({ from: { address: "jemand@unbekannt.example", name: `Jemand ${lone}` }, subject: `Auch hier ${lone}`, text: `Nur Text ${lone}` });
    const result = await syncMailbox();
    expect(result.state, result.error).toBe("ok");
    expect(result.counts).toMatchObject({ fetched: 2, ignored: 1, unassigned: 1, failed: 0 });
    const ignored = await prisma.mailMessage.findFirstOrThrow({ where: { graphId: mail.id } });
    expect(ignored).toMatchObject({ status: "IGNORED", fromName: "Anna \ufffd", subject: "Abgeschnitten \ufffd", ccRecipients: [{ address: "chef@alpha.example", name: "Chef \ufffd" }] });
    expect((ignored.headers as Record<string, string>)["list-id"]).toBe("liste \ufffd");
    const unassigned = await prisma.mailMessage.findFirstOrThrow({ where: { graphId: unknown.id } });
    // Auch Zuordnung, Protokoll (JSON) und Benachrichtigung kommen damit zurecht.
    const assigned = await assignMailMessage(f.adminCtx, unassigned.id, assignMailSchema.parse({ organizationId: f.orgA.id, newContact: { lastName: `Jemand ${lone}` } }));
    expect(assigned.createdTicket).toBe(true);
    expect((await getTicket(f.adminCtx, assigned.ticketId)).subject).toBe("Auch hier \ufffd");
  });

  it("lässt sich von präpariertem HTML nicht aufhalten: übertiefe Verschachtelung, überlanger Inhalt, relative Links", async () => {
    // 150.000 ineinander geschachtelte Elemente würden den HTML-Parser rund eine Viertelminute beschäftigen – je Durchlauf.
    const deep = fake.deliver({ from: "anna@alpha.example", subject: "Tief verschachtelt", html: `${"<div>".repeat(150_000)}Bitte um Rückruf${"</div>".repeat(150_000)}` });
    const long = fake.deliver({ from: "anna@alpha.example", subject: "Überlang", html: `<p>ANFANG</p>${"<p>Zeile mit etwas Text darin.</p>".repeat(90_000)}<p>ENDE-DER-NACHRICHT</p>` });
    const links = fake.deliver({ from: "anna@alpha.example", subject: "Links", html: '<p><a href="/api/v1/auth/logout">Bitte hier klicken</a> <a href="https://hilfe.example/a">Hilfe</a></p>' });
    const started = Date.now();
    expect(await sync()).toMatchObject({ tickets: 3, failed: 0 });
    expect(Date.now() - started).toBeLessThan(15_000);

    const body = async (graphId: string) => {
      const row = await prisma.mailMessage.findFirstOrThrow({ where: { graphId } });
      return { row, comment: (await getTimeline(f.adminCtx, row.ticketId!)).comments[0]!.bodyHtml };
    };
    const deepResult = await body(deep.id);
    expect(deepResult.comment).toBe("<p>Bitte um Rückruf</p><p><em>Die Formatierung dieser E-Mail wurde entfernt: Ihr HTML ist ungewöhnlich tief verschachtelt.</em></p>");
    const longResult = await body(long.id);
    // (Vergleiche als Wahrheitswerte: Eine fehlgeschlagene Erwartung soll nicht ein Megabyte Text ausgeben.)
    expect(longResult.comment.startsWith("<p>ANFANG</p>")).toBe(true);
    expect(longResult.comment.includes("Die Nachricht wurde gekürzt")).toBe(true);
    expect(longResult.comment.length).toBeLessThan(160_000);
    expect(longResult.row.bodyHtml.includes("ENDE-DER-NACHRICHT")).toBe(false);
    expect(longResult.row.bodyHtml.endsWith("<p><em>Das Original wurde gekürzt: Die E-Mail ist zu lang, um vollständig gespeichert zu werden. Die vollständige Nachricht liegt im Postfach.</em></p>")).toBe(true);
    expect(longResult.row.bodyHtml.length).toBeLessThan(1_001_000);
    const linkResult = await body(links.id);
    expect(linkResult.comment).toBe('<p><a rel="noopener noreferrer nofollow" target="_blank">Bitte hier klicken</a> <a href="https://hilfe.example/a" rel="noopener noreferrer nofollow" target="_blank">Hilfe</a></p>');
    expect(linkResult.row.bodyHtml).not.toContain("/api/v1/");
  }, 60_000);

  it("verarbeitet große Posteingänge seitenweise", async () => {
    for (let i = 1; i <= 120; i++) fake.deliver({ from: "jemand@unbekannt.example", subject: `Massenmail ${i}`, html: "<p>x</p>", receivedAt: new Date(Date.now() - (200 - i) * 1000) });
    expect(await sync()).toMatchObject({ fetched: 120, unassigned: 120 });
    expect(fake.requestsMatching("GET", /messages\/delta$/).length).toBeGreaterThanOrEqual(3);
    expect(await prisma.mailMessage.count()).toBe(120);
  }, 60_000);

  it("sortiert automatische und eigene Nachrichten aus, ohne Tickets anzulegen", async () => {
    const { id: ticketId } = await createTicket(f.agentCtx, ticketInput(f));
    const ticket = await getTicket(f.agentCtx, ticketId);
    const cases: [string, Parameters<FakeGraph["deliver"]>[0]][] = [
      ["Abwesenheitsnotiz", { from: "anna@alpha.example", subject: `Automatische Antwort: [SD-${ticket.number}]`, html: "<p>Ich bin im Urlaub.</p>", headers: { "Auto-Submitted": "auto-replied" } }],
      ["Exchange-Unterdrückung", { from: "anna@alpha.example", subject: "Abwesend", html: "<p>x</p>", headers: { "X-Auto-Response-Suppress": "All" } }],
      ["Newsletter", { from: "news@alpha.example", subject: "Neuigkeiten", html: "<p>x</p>", headers: { "List-Unsubscribe": "<mailto:abmelden@alpha.example>" } }],
      ["Massenmail", { from: "anna@alpha.example", subject: "Rundschreiben", html: "<p>x</p>", headers: { Precedence: "bulk" } }],
      ["Systemabsender", { from: "no-reply@alpha.example", subject: "Ihr Passwort", html: "<p>x</p>" }],
      ["Lesebestätigung", { from: "anna@alpha.example", subject: "Gelesen: Druckproblem", html: "<p>x</p>", headers: { "Content-Type": "multipart/report; report-type=disposition-notification" } }],
      ["Eigene Nachricht", { from: fake.mailbox, subject: "Von uns selbst", html: "<p>x</p>" }],
      ["Ohne Absender", { from: null, subject: "Kaputt", html: "<p>x</p>" }],
    ];
    const delivered = cases.map(([, input]) => fake.deliver(input));
    // „Auto-Submitted: no“ ist ausdrücklich KEINE automatische Nachricht.
    fake.deliver({ from: "anna@alpha.example", subject: "Von Hand geschrieben", html: "<p>Hallo</p>", headers: { "Auto-Submitted": "no" } });
    expect(await sync()).toMatchObject({ ignored: 8, tickets: 1, replies: 0 });
    const ignored = await prisma.mailMessage.findMany({ where: { status: "IGNORED" } });
    expect(ignored).toHaveLength(8);
    expect(ignored.every((m) => m.ticketId === null && m.statusReason)).toBe(true);
    expect(ignored.find((m) => m.subject === "Von uns selbst")).toMatchObject({ statusReason: "Eigene Nachricht des Support-Postfachs", internetMessageId: null });
    expect((await getTimeline(f.agentCtx, ticketId)).comments).toHaveLength(1);
    expect(delivered.every((m) => fake.messages.get(m.id)!.isRead === false)).toBe(true);
    expect(await prisma.notification.count({ where: { type: "MAIL_UNASSIGNED" } })).toBe(0);
  });

  it("hält eine fehlerhafte Nachricht fest, verarbeitet die übrigen und versucht es später erneut", async () => {
    const bad = fake.deliver({ from: "anna@alpha.example", subject: "Kaputte Nachricht", html: "<p>später lesbar</p>", receivedAt: new Date(Date.now() - 120_000) });
    fake.deliver({ from: "bernd@beta.example", subject: "Gute Nachricht", html: "<p>ok</p>" });
    // Graph liefert für genau diese Nachricht dauerhaft einen Serverfehler (auch nach den Wiederholungen des Clients).
    fake.failNext({ method: "GET", path: new RegExp(`/messages/${bad.id}$`), status: 500, times: 100 });
    const t0 = new Date();
    const first = await syncMailbox(t0);
    expect(first).toMatchObject({ state: "ok", counts: { fetched: 2, tickets: 1, failed: 1 } });
    let row = await prisma.mailMessage.findFirstOrThrow({ where: { graphId: bad.id } });
    expect(row).toMatchObject({ status: "FAILED", attempts: 1, subject: "Kaputte Nachricht", fromAddress: "anna@alpha.example" });
    expect(row.statusReason).toMatch(/Versuch 1 von 5/);
    expect(row.nextAttemptAt!.getTime()).toBe(t0.getTime() + 2 * 60_000);

    // Vor Ablauf der Wartezeit kein neuer Versuch; danach erneut – weiterhin erfolglos.
    expect((await syncMailbox(new Date(t0.getTime() + 60_000))).counts).toMatchObject({ retried: 0 });
    expect((await syncMailbox(new Date(t0.getTime() + 3 * 60_000))).counts).toMatchObject({ retried: 1, failed: 1 });
    row = await prisma.mailMessage.findFirstOrThrow({ where: { graphId: bad.id } });
    expect(row.attempts).toBe(2);

    // Graph liefert wieder: Die Nachricht wird nachgeholt – genau einmal.
    fake.clearFailures();
    expect((await syncMailbox(new Date(t0.getTime() + 20 * 60_000))).counts).toMatchObject({ retried: 1, tickets: 1, failed: 0 });
    row = await prisma.mailMessage.findFirstOrThrow({ where: { graphId: bad.id } });
    expect(row).toMatchObject({ status: "PROCESSED", lastError: null, nextAttemptAt: null });
    expect(await prisma.ticket.count()).toBe(2);
    expect(await prisma.mailMessage.count()).toBe(2);
  }, 120_000);

  it("bricht den Lauf ab, wenn Graph gestört ist, und holt alles nach – ohne Nachrichten zu verlieren oder doppelt zu übernehmen", async () => {
    for (let i = 1; i <= 6; i++) fake.deliver({ from: "anna@alpha.example", subject: `Während der Störung ${i}`, html: "<p>x</p>", receivedAt: new Date(Date.now() - (10 - i) * 60_000) });
    // Jeder Abruf einer Nachricht scheitert mit 503 (auch nach den Wiederholungen des Clients).
    fake.failNext({ method: "GET", path: /^\/v1\.0\/users\/[^/]+\/messages\/[^/]+$/, status: 503, times: 1000 });
    const t0 = new Date();
    const failed = await syncMailbox(t0);
    // Nach drei vorübergehenden Fehlern in Folge endet der Lauf; der Fortschritt wird nicht gespeichert.
    expect(failed).toMatchObject({ state: "error", counts: { fetched: 3, failed: 3, tickets: 0 } });
    expect(failed.error).toMatch(/vorübergehend nicht verfügbar \(503/);
    expect(await prisma.mailSyncState.count()).toBe(0);
    expect((await prisma.mailbox.findFirstOrThrow()).lastSyncError).toMatch(/503/);
    expect(await prisma.mailMessage.count({ where: { status: "FAILED" } })).toBe(3);

    // Graph ist wieder erreichbar: Die drei festgehaltenen Nachrichten folgen nach ihrer Wartezeit, die übrigen sofort.
    fake.clearFailures();
    expect((await syncMailbox(new Date(t0.getTime() + 60_000))).counts).toMatchObject({ retried: 0, fetched: 3, tickets: 3 });
    expect((await syncMailbox(new Date(t0.getTime() + 3 * 60_000))).counts).toMatchObject({ retried: 3, tickets: 3, fetched: 0 });
    expect(await prisma.ticket.count()).toBe(6);
    expect(await prisma.mailMessage.count({ where: { status: "PROCESSED" } })).toBe(6);
    expect((await prisma.mailbox.findFirstOrThrow()).lastSyncError).toBeNull();
  }, 120_000);

  it("gibt nach fünf Versuchen auf und meldet die Nachricht den zuständigen Benutzern", async () => {
    const bad = fake.deliver({ from: "anna@alpha.example", subject: "Dauerhaft kaputt", html: "<p>x</p>" });
    fake.failNext({ method: "GET", path: new RegExp(`/messages/${bad.id}$`), status: 400, code: "ErrorCorruptData", times: 100 });
    let now = new Date();
    for (let i = 0; i < 6; i++) {
      await syncMailbox(now);
      now = new Date(now.getTime() + 3 * 3_600_000);
    }
    const row = await prisma.mailMessage.findFirstOrThrow({ where: { graphId: bad.id } });
    expect(row).toMatchObject({ status: "FAILED", attempts: 5, nextAttemptAt: null });
    expect(row.statusReason).toMatch(/endgültig fehlgeschlagen/);
    expect(await notificationsOf(f.admin.id)).toMatchObject([{ type: "MAIL_UNASSIGNED", title: "E-Mail konnte nicht verarbeitet werden", mailMessageId: row.id }]);
    expect(await notificationsOf(f.restricted.id)).toHaveLength(0);
  });

  it("meldet Zugriffsprobleme verständlich am Postfach, erneuert abgelaufene Token und beachtet Retry-After", async () => {
    fake.forbidden = true;
    const failed = await syncMailbox();
    expect(failed.state).toBe("error");
    let mailbox = await prisma.mailbox.findFirstOrThrow();
    expect(mailbox.lastSyncError).toMatch(/keinen Zugriff auf das Postfach support@xperteer\.example \(403 ErrorAccessDenied\)/);
    expect(mailbox.lastSyncErrorAt).not.toBeNull();
    expect(mailbox.lastSyncAt).toBeNull();

    fake.forbidden = false;
    fake.revokeTokens(); // nächste Anfrage: 401 → neues Token, einmalige Wiederholung
    fake.failNext({ method: "GET", path: /messages\/delta$/, status: 429, retryAfter: 1 });
    fake.deliver({ from: "anna@alpha.example", subject: "Nach der Störung", html: "<p>x</p>" });
    const tokensBefore = fake.tokenRequests;
    const started = Date.now();
    expect(await sync()).toMatchObject({ tickets: 1 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(1000);
    expect(fake.tokenRequests).toBe(tokensBefore + 1);
    mailbox = await prisma.mailbox.findFirstOrThrow();
    expect(mailbox).toMatchObject({ lastSyncError: null, lastSyncErrorAt: null });
    expect(mailbox.lastSyncAt).not.toBeNull();
  });
});

describe("E-Mail-Eingang: Inhalte und Anhänge", () => {
  it("bereinigt feindliches HTML, lädt keine entfernten Inhalte und bindet eingebettete Rasterbilder als Anhänge ein", async () => {
    const mail = fake.deliver({
      from: "anna@alpha.example",
      subject: "Screenshot",
      html: `<html><head><title>Titel</title><style>p{position:fixed}</style></head><body>
        <p onclick="steal()" style="position:fixed;top:0">Siehe Bild: <img src="cid:Bild1@01DB.ABC" alt="Screenshot"></p>
        <p>Signatur: <img src="cid:evil-svg" alt="Logo"> <img src="https://tracker.example/pixel.gif?id=42" width="1" height="1"> <img src="http://cdn.example/banner.png" alt="Werbebanner"></p>
        <script>alert(1)</script><iframe src="https://boese.example"></iframe>
        <form action="https://phish.example"><input name="pw"></form>
        <a href="javascript:alert(1)">Klick</a> <a href="https://hilfe.example/artikel">Hilfe</a>
        <img src="/api/v1/attachments/fremde-id?inline=1" alt="fremder Anhang">
      </body></html>`,
      attachments: [
        { name: "image001.png", contentType: "image/png", isInline: true, contentId: "<bild1@01db.abc>", data: PNG },
        { name: "logo.svg", contentType: "image/png", isInline: true, contentId: "evil-svg", data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') },
        { name: "../../etc/Protokoll<1>.log", contentType: "application/x-msdownload", data: Buffer.from("2026-10-13 ERROR Deadlock") },
      ],
    });
    expect(await sync()).toMatchObject({ tickets: 1 });
    const row = await prisma.mailMessage.findFirstOrThrow({ where: { graphId: mail.id } });
    const { comments } = await getTimeline(f.adminCtx, row.ticketId!);
    const body = comments[0]!.bodyHtml;
    const attachments = comments[0]!.attachments;
    expect(attachments.map((a) => [a.fileName, a.mimeType])).toEqual([
      ["image001.png", "image/png"],
      ["logo.svg", "text/plain"], // Typ aus dem Inhalt – nicht „image/png“, wie der Absender behauptet
      ["Protokoll1.log", "text/plain"],
    ]);
    const png = attachments[0]!;
    expect(body).toContain(`<img src="/api/v1/attachments/${png.id}?inline=1" alt="Screenshot" />`);
    // SVG wird nie eingebettet; entfernte Bilder werden durch ihren Alternativtext ersetzt, Zählpixel entfallen.
    expect(body).toContain("[Bild: Logo]");
    expect(body).toContain("[Bild: Werbebanner]");
    expect(body).toContain("[Bild: fremder Anhang]");
    expect(body).not.toMatch(/tracker\.example|cdn\.example|fremde-id|<script|alert\(|<iframe|<form|<input|onclick|style=|javascript:|position:fixed|Titel/);
    expect(body).toContain('<a href="https://hilfe.example/artikel" rel="noopener noreferrer nofollow" target="_blank">Hilfe</a>');
    expect(row.bodyHtml).not.toMatch(/tracker\.example|<script|onclick|style=/);
    expect(row.bodyText).toContain("Siehe Bild:");
    // Die Dateien liegen in der Dateiablage und sind über die angemeldete API abrufbar – nur im Kundenumfang.
    const file = await getAttachmentFile(f.restrictedCtx, png.id);
    expect(Buffer.from(await new Response(file.stream).arrayBuffer()).equals(PNG)).toBe(true);
    const stored = await prisma.attachment.findUniqueOrThrow({ where: { id: png.id } });
    expect(stored).toMatchObject({ uploadedById: null, organizationId: f.orgA.id, commentId: comments[0]!.id });
  });

  it("vermerkt nicht übernommene Anhänge sichtbar, statt die Nachricht scheitern zu lassen", async () => {
    const big = Buffer.alloc(26 * 1024 * 1024, 1);
    const mail = fake.deliver({
      from: "anna@alpha.example",
      subject: "Viele Anhänge",
      html: "<p>Siehe Anhänge</p>",
      attachments: [
        { name: "datenbank.bak", data: Buffer.from("x"), reportedSize: 27 * 1024 * 1024 },
        { name: "getarnt.zip", data: big, reportedSize: 1000 }, // gemeldete Größe gelogen: Grenze greift beim Laden
        { name: "Weitergeleitet.msg", kind: "item", data: Buffer.from("MIME") },
        { name: "Freigabe.docx", kind: "reference" },
        { name: "leer.txt", data: Buffer.alloc(0) },
        { name: "ok.txt", data: Buffer.from("alles gut") },
      ],
    });
    const broken = mail.attachments[5]!;
    fake.failNext({ method: "GET", path: new RegExp(`/attachments/${broken.id}/\\$value$`), status: 404, code: "ErrorItemNotFound" });
    mail.attachments.push({ ...broken, id: "zweite-ok", name: "zweite.txt" });
    expect(await sync()).toMatchObject({ tickets: 1, failed: 0 });
    const row = await prisma.mailMessage.findFirstOrThrow({ where: { graphId: mail.id } });
    const { comments } = await getTimeline(f.adminCtx, row.ticketId!);
    const body = comments[0]!.bodyHtml;
    expect(body).toContain("Anhang „datenbank.bak“ (27 MB) wurde nicht übernommen: größer als das Limit von 25 MB.");
    expect(body).toContain("Anhang „getarnt.zip“ wurde nicht übernommen: größer als das Limit von 25 MB.");
    expect(body).toContain("Anhang „Weitergeleitet.msg“ wurde nicht übernommen: Angehängte Outlook-Elemente");
    expect(body).toContain("Anhang „Freigabe.docx“ wurde nicht übernommen: Verknüpfungen zu Cloud-Dateien");
    expect(body).toContain("Anhang „leer.txt“ wurde nicht übernommen: Die Datei ist leer.");
    expect(body).toContain("Anhang „ok.txt“ wurde nicht übernommen: Die Datei konnte nicht aus dem Postfach geladen werden.");
    expect(comments[0]!.attachments.map((a) => a.fileName)).toEqual(["zweite.txt"]);
    expect(row).toMatchObject({ status: "PROCESSED", hasAttachments: true });
  }, 60_000);

  it("begrenzt die Zahl der Anhänge und die Länge der Nachricht mit sichtbarem Hinweis", async () => {
    const mail = fake.deliver({
      from: "anna@alpha.example",
      subject: "Sehr lang",
      html: `<p>Anfang</p>${"<p>Zeile mit etwas Text darin.</p>".repeat(8000)}<p>ENDE-DER-NACHRICHT</p>`,
      attachments: Array.from({ length: 33 }, (_, i) => ({ name: `datei-${String(i + 1).padStart(2, "0")}.txt`, data: Buffer.from(`Inhalt ${i}`) })),
    });
    expect(await sync()).toMatchObject({ tickets: 1 });
    const row = await prisma.mailMessage.findFirstOrThrow({ where: { graphId: mail.id } });
    const { comments } = await getTimeline(f.adminCtx, row.ticketId!);
    expect(comments[0]!.attachments).toHaveLength(30);
    expect(comments[0]!.bodyHtml).toContain("Die E-Mail enthält 33 Anhänge; übernommen wurden nur die ersten 30.");
    expect(comments[0]!.bodyHtml).toContain("Die Nachricht wurde gekürzt");
    expect(comments[0]!.bodyHtml).not.toContain("ENDE-DER-NACHRICHT");
    expect(comments[0]!.bodyHtml.length).toBeLessThan(160_000);
    // Das Original ist vollständig gespeichert.
    expect(row.bodyHtml).toContain("ENDE-DER-NACHRICHT");
  });

  it("übernimmt auch E-Mails ohne Text und ohne Betreff", async () => {
    fake.deliver({ from: "anna@alpha.example", subject: "", html: "<div><br></div>", attachments: [{ name: "foto.png", contentType: "image/png", data: PNG }] });
    expect(await sync()).toMatchObject({ tickets: 1 });
    const ticket = await prisma.ticket.findFirstOrThrow();
    expect(ticket.subject).toBe("(Kein Betreff)");
    const { comments } = await getTimeline(f.adminCtx, ticket.id);
    expect(comments[0]!.bodyHtml).toContain("(Die E-Mail enthält keinen Text.)");
    expect(comments[0]!.attachments).toHaveLength(1);
  });
});

describe("Öffentlich/intern bleibt getrennt", () => {
  it("eine Kundenantwort per E-Mail ändert nichts an internen Notizen und erscheint als öffentliche Nachricht", async () => {
    const first = fake.deliver({ from: "anna@alpha.example", subject: "Frage", html: "<p>Frage</p>" });
    await sync();
    const ticketId = (await prisma.mailMessage.findFirstOrThrow({ where: { graphId: first.id } })).ticketId!;
    await addComment(f.agentCtx, ticketId, createCommentSchema.parse({ kind: "INTERNAL_NOTE", bodyHtml: html("Nur intern: Kunde ist schwierig") }));
    fake.deliver({ from: "anna@alpha.example", subject: "AW: Frage", inReplyTo: first.internetMessageId!, html: "<p>Nachfrage</p>" });
    await sync();
    const { comments } = await getTimeline(f.adminCtx, ticketId);
    expect(comments.map((c) => [c.visibility, c.authorType, c.mail?.direction ?? null])).toEqual([
      ["PUBLIC", "CONTACT", "INBOUND"],
      ["INTERNAL", "AGENT", null],
      ["PUBLIC", "CONTACT", "INBOUND"],
    ]);
  });
});
