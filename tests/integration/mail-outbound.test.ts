import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { ConflictError, MailDisabledError, NotFoundError, ValidationError } from "@/lib/errors";
import { uploadAttachment } from "@/modules/attachments/service";
import { syncMailbox } from "@/modules/mail/inbound";
import { retryOutboundMail, sendQueuedMail, setOutboundSleep } from "@/modules/mail/outbound";
import { createCommentSchema } from "@/modules/tickets/schemas";
import { listUsers } from "@/modules/users/service";
import { addComment, createTicket, getTicket, getTimeline, mergeTickets } from "@/modules/tickets/service";
import { dispatchOutbox } from "@/worker/jobs";
import type { FakeGraph } from "../support/fake-graph";
import { html, seedFixtures, type Fixtures } from "./helpers";
import { createMailbox, disableMail, notificationsOf, PNG, publicReply, startFakeGraph, stopFakeGraph, ticketInput, pointAppAtFakeGraph } from "./mail-helpers";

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
  pointAppAtFakeGraph(fake);
  fake.messages.clear();
  fake.sent.length = 0;
  fake.clearFailures();
  fake.forbidden = false;
  fake.hideSentForGets = 0;
  fake.resetLog();
  await createMailbox(fake, { signatureHtml: '<p>Freundliche Grüße<br>{{agent.name}}</p><p><a href="mailto:{{ agent.email }}">{{agent.email}}</a> · xperteer GmbH</p>' });
});

const outbound = () => prisma.mailMessage.findMany({ where: { direction: "OUTBOUND" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
const onlyOutbound = async () => {
  const rows = await outbound();
  expect(rows).toHaveLength(1);
  return rows[0]!;
};
const send = async (now?: Date) => {
  const result = await sendQueuedMail({ now });
  expect(result.state).toBe("ok");
  return result.counts;
};

/** Die Signatur im gespeicherten Inhalt (zwischen den Markierungen des Systems). */
const signatureOf = (bodyHtml: string) => bodyHtml.slice(bodyHtml.indexOf('<span data-type="sd-signature"></span>'), bodyHtml.indexOf('<span data-type="sd-signature-end"></span>'));

/** Ticket, das aus einer eingegangenen E-Mail entstanden ist. */
async function ticketFromMail(extra: Partial<Parameters<FakeGraph["deliver"]>[0]> = {}) {
  const inbound = fake.deliver({ from: { address: "anna@alpha.example", name: "Anna Albrecht" }, subject: "Druckproblem Lieferschein", html: "<p>Das Layout ist verschoben.</p>", ...extra });
  expect((await syncMailbox()).state).toBe("ok");
  const row = await prisma.mailMessage.findFirstOrThrow({ where: { graphId: inbound.id } });
  const ticket = await getTicket(f.adminCtx, row.ticketId!);
  fake.resetLog();
  return { inbound, ticket };
}

describe("E-Mail-Versand öffentlicher Antworten", () => {
  it("gestaltet die Signatur mit den Angaben des Mitarbeiters und bettet das Logo ein", async () => {
    await prisma.mailbox.updateMany({
      data: { signatureHtml: "<p>Mit freundlichen Grüßen</p><p><strong>{{agent.name}}</strong><br>{{agent.title}} | xperteer GmbH</p><p>{{logo}}</p><p>{{agent.contact}}</p><p>---</p><p>xperteer GmbH | Sitz: Wegberg</p>" },
    });
    await prisma.user.update({ where: { id: f.agent.id }, data: { jobTitle: "SAP-Berater", phone: "+49 2434 8003718" } });
    const { ticket } = await ticketFromMail();
    await addComment(f.agentCtx, ticket.id, publicReply("Erledigt.", { to: ["anna@alpha.example"], cc: [] }));
    const message = await onlyOutbound();
    // Gespeichert: schlichter Text mit den eingesetzten Angaben; fehlende Mobilnummer hinterlässt keine Lücke.
    expect(message.bodyHtml).toContain("<strong>Ben Agent</strong><br />SAP-Berater | xperteer GmbH");
    expect(message.bodyHtml).toMatch(/T <a href="tel:\+4924348003718"[^>]*>\+49 2434 8003718<\/a> \| <a href="mailto:agent@test\.local"/);
    expect(signatureOf(message.bodyHtml)).not.toMatch(/style=|\{\{|<img/);

    await dispatchOutbox();
    const sent = fake.sent[0]!;
    expect(sent.bodyHtml).toContain('<img src="cid:sd-signature-logo"');
    expect(sent.bodyHtml).toMatch(/<strong style="color:#2f3a81;font-weight:700">Ben Agent<\/strong>/);
    expect(sent.bodyHtml).toMatch(/font-size:8pt[^"]*">xperteer GmbH \| Sitz: Wegberg/);
    expect(sent.bodyHtml).not.toMatch(/data-type|---/);
    // Das Logo reist als eingebettetes Bild mit – kein Nachladen beim Empfänger.
    expect(sent.attachments).toEqual([{ name: "xperteer.png", size: expect.any(Number), contentType: "image/png" }]);
    expect(sent.inlineContentIds).toEqual(["sd-signature-logo"]);

    // Ohne Signaturangaben in der Verwaltung der Benutzer bleibt alles wie bisher pflegbar.
    const users = await listUsers(f.adminCtx);
    expect(users.find((u) => u.id === f.agent.id)).toMatchObject({ jobTitle: "SAP-Berater", phone: "+49 2434 8003718", mobile: null });
  });

  it("sendet die Antwort im Verlauf der eingegangenen E-Mail – mit genau den bestätigten Empfängern, Signatur und Anhängen", async () => {
    const { inbound, ticket } = await ticketFromMail({
      cc: ["chef@alpha.example"],
      replyTo: "ticket-system@alpha.example",
      html: '<p>Siehe Bild <img src="cid:logo1" alt="Logo"></p>',
      attachments: [{ name: "logo.png", contentType: "image/png", isInline: true, contentId: "logo1", data: PNG }],
    });
    const smallData = Buffer.from("Schritt 1: Layout zurücksetzen");
    const small = await uploadAttachment(f.agentCtx, { ticketRef: ticket.id, fileName: "anleitung.txt", data: smallData });
    const largeData = Buffer.alloc(3 * 1024 * 1024 + 500_000, 0);
    const large = await uploadAttachment(f.agentCtx, { ticketRef: ticket.id, fileName: "hotfix.bin", data: largeData });

    const agentWithMarkup = { ...f.agentCtx, user: { ...f.agentCtx.user!, name: 'Ben <script>alert(1)</script> "Agent"' } };
    const created = await addComment(
      agentWithMarkup,
      ticket.id,
      publicReply("Bitte spielen Sie den Hotfix ein.", { to: ["Anna@Alpha.example", "anna@alpha.example"], cc: ["Einkauf@alpha.example", "anna@alpha.example"] }, { attachmentIds: [small.id, large.id], setStatus: "PENDING" }),
    );
    expect(created.mailMessageId).toEqual(expect.any(String));

    // In derselben Transaktion vorgemerkt: Empfänger normalisiert, Betreff mit Kennung, Inhalt mit Signatur.
    let message = await onlyOutbound();
    expect(message).toMatchObject({ status: "QUEUED", commentId: created.id, ticketId: ticket.id, organizationId: f.orgA.id, fromAddress: fake.mailbox, hasAttachments: true, attempts: 0 });
    expect(message.toRecipients).toEqual([{ address: "anna@alpha.example", name: "Anna Albrecht" }]);
    expect(message.ccRecipients).toEqual([{ address: "einkauf@alpha.example", name: null }]);
    expect(message.subject).toBe(`AW: Druckproblem Lieferschein [SD-${ticket.number}]`);
    expect(message.bodyHtml).toContain("<p>Bitte spielen Sie den Hotfix ein.</p>");
    expect(message.bodyHtml).toContain('Freundliche Grüße<br />Ben &lt;script&gt;alert(1)&lt;/script&gt; "Agent"');
    expect(message.bodyHtml).toContain('<a href="mailto:agent@test.local"');
    expect(message.bodyHtml).not.toMatch(/<script|\{\{/);
    // Die gespeicherte Nachricht im Ticket bleibt ohne Signatur.
    const { comments } = await getTimeline(f.agentCtx, ticket.id);
    expect(comments.at(-1)!.bodyHtml).toBe("<p>Bitte spielen Sie den Hotfix ein.</p>");
    expect(comments.at(-1)!.mail).toMatchObject({ direction: "OUTBOUND", status: "QUEUED", to: [{ address: "anna@alpha.example" }], cc: [{ address: "einkauf@alpha.example" }] });
    // Die verwendeten CC-Empfänger sind die Vorgabe für die nächste Antwort; Status und Zuweisung wie bisher.
    const after = await getTicket(f.agentCtx, ticket.id);
    expect(after).toMatchObject({ ccEmails: ["einkauf@alpha.example"], status: "PENDING" });
    expect(after.assignee?.id).toBe(f.agent.id);
    expect(after.firstRespondedAt).not.toBeNull();
    expect(fake.sent).toHaveLength(0); // der Versand selbst läuft asynchron

    // Auslöser: Outbox-Ereignis der Antwort.
    const dispatched = await dispatchOutbox();
    expect(dispatched.failed).toBe(0);
    expect(fake.sent).toHaveLength(1);
    const sent = fake.sent[0]!;
    // Empfänger exakt wie bestätigt – nicht der von Exchange vorgeschlagene Reply-To-Empfänger.
    expect(sent.to).toEqual(["anna@alpha.example"]);
    expect(sent.cc).toEqual(["einkauf@alpha.example"]);
    expect(sent.bcc).toEqual([]);
    expect(sent.subject).toBe(`AW: Druckproblem Lieferschein [SD-${ticket.number}]`);
    // Antwort auf die eingegangene Nachricht: Exchange setzt In-Reply-To/References und hält die Unterhaltung zusammen.
    expect(sent.replyToId).toBe(inbound.id);
    expect(sent.inReplyTo).toBe(inbound.internetMessageId);
    expect(sent.conversationId).toBe(inbound.conversationId);
    // Kein zitierter Verlauf, kein fremder Inhalt – genau der vorgemerkte Stand.
    // Die Antwort unverändert, die Signatur gestaltet (Schrift, Farben) – ohne Markierungen des Systems.
    expect(sent.bodyHtml).toContain("<p>Bitte spielen Sie den Hotfix ein.</p>");
    expect(sent.bodyHtml).toContain('Freundliche Grüße<br />Ben &lt;script&gt;alert(1)&lt;/script&gt; "Agent"');
    expect(sent.bodyHtml).toMatch(/<a href="mailto:agent@test\.local" style="color:#0089d3;text-decoration:none">/);
    expect(sent.bodyHtml).not.toMatch(/data-type|<script/);
    expect(signatureOf(message.bodyHtml)).not.toContain("style=");
    expect(sent.bodyHtml).not.toContain("Das Layout ist verschoben");
    expect(sent.bodyHtml).not.toContain("Von:");
    // Anhänge der Antwort (klein direkt, groß per Upload-Sitzung); das eingebettete Bild der Vorlage wurde entfernt.
    expect(sent.attachments).toEqual([
      { name: "anleitung.txt", size: smallData.length, contentType: "text/plain" },
      { name: "hotfix.bin", size: largeData.length, contentType: "application/octet-stream" },
    ]);
    expect(fake.requestsMatching("POST", /createUploadSession$/)).toHaveLength(1);
    expect(sent.headers).toContainEqual({ name: "x-servicedesk-message", value: message.id });

    message = await onlyOutbound();
    expect(message).toMatchObject({ status: "SENT", graphId: sent.id, internetMessageId: sent.internetMessageId, conversationId: inbound.conversationId, lastError: null, nextAttemptAt: null });
    expect(message.sentAt).not.toBeNull();
    expect((await getTimeline(f.agentCtx, ticket.id)).comments.at(-1)!.mail).toMatchObject({ status: "SENT" });
    expect(fake.drafts()).toHaveLength(0);

    // Ein weiterer Lauf sendet nichts erneut.
    await send();
    await dispatchOutbox();
    expect(fake.sent).toHaveLength(1);

    // Die Antwort des Kunden auf unsere E-Mail findet über References zurück zum Ticket.
    const customerReply = fake.deliver({ from: "anna@alpha.example", subject: `AW: Druckproblem Lieferschein [SD-${ticket.number}]`, inReplyTo: sent.internetMessageId, references: [inbound.internetMessageId!, sent.internetMessageId], conversationId: inbound.conversationId, html: "<p>Hat funktioniert, danke!</p>" });
    expect((await syncMailbox()).counts).toMatchObject({ replies: 1, tickets: 0 });
    expect((await getTicket(f.agentCtx, ticket.id)).status).toBe("OPEN");

    // Die zweite Antwort hängt an der jüngsten Nachricht des Verlaufs; der Betreff wird nicht gestapelt.
    await addComment(f.agentCtx, ticket.id, publicReply("Gern geschehen.", { to: ["anna@alpha.example"] }));
    await dispatchOutbox();
    expect(fake.sent).toHaveLength(2);
    expect(fake.sent[1]!.subject).toBe(`AW: Druckproblem Lieferschein [SD-${ticket.number}]`);
    expect(fake.sent[1]!.replyToId).toBe(customerReply.id);
    expect(fake.sent[1]!.inReplyTo).toBe(customerReply.internetMessageId);
    expect(fake.sent[1]!.conversationId).toBe(inbound.conversationId);
    expect((await getTicket(f.agentCtx, ticket.id)).ccEmails).toEqual([]);
  }, 60_000);

  it("hängt Dateien im Grenzbereich um 3 MB direkt an, wenn Graph die Upload-Sitzung als zu klein ablehnt", async () => {
    // Die Dokumentation nennt „3 MB“ als Grenze, ohne dezimal oder binär zu sagen: 3.050.000 Bytes liegen dazwischen.
    const { id } = await createTicket(f.agentCtx, ticketInput(f));
    const file = await uploadAttachment(f.agentCtx, { ticketRef: id, fileName: "grenzfall.bin", data: Buffer.alloc(3_050_000, 0) });
    await addComment(f.agentCtx, id, publicReply("Datei im Grenzbereich", { to: ["anna@alpha.example"] }, { attachmentIds: [file.id] }));
    expect(await send()).toMatchObject({ sent: 1, failed: 0 });
    expect(fake.sent[0]!.attachments).toEqual([{ name: "grenzfall.bin", size: 3_050_000, contentType: "application/octet-stream" }]);
    expect(fake.requestsMatching("POST", /createUploadSession$/)).toHaveLength(1); // abgelehnt: zu klein für eine Upload-Sitzung
    expect(fake.requestsMatching("POST", /\/attachments$/)).toHaveLength(1); // danach direkt angehängt
  });

  it("beginnt für Tickets ohne E-Mail-Verlauf eine neue Unterhaltung und trägt die Ticketkennung im Betreff", async () => {
    const { id } = await createTicket(f.agentCtx, ticketInput(f, { subject: "AW: Re: Telefonische Anfrage" }));
    const ticket = await getTicket(f.agentCtx, id);
    await addComment(f.agentCtx, id, publicReply("Wie besprochen erhalten Sie die Anleitung.", { to: ["anna@alpha.example"] }));
    expect(await send()).toMatchObject({ sent: 1, finalized: 1 });
    const sent = fake.sent[0]!;
    expect(sent.subject).toBe(`Telefonische Anfrage [SD-${ticket.number}]`);
    expect(sent.replyToId).toBeNull();
    expect(sent.inReplyTo).toBeNull();
    expect(sent.headers).toContainEqual({ name: "x-servicedesk-message", value: (await onlyOutbound()).id });
    expect(fake.requestsMatching("POST", /createReply$/)).toHaveLength(0);

    // Der Kunde antwortet: Zuordnung über die Message-ID unserer E-Mail.
    fake.deliver({ from: "anna@alpha.example", subject: "Re: Telefonische Anfrage", inReplyTo: sent.internetMessageId, html: "<p>Danke</p>" });
    expect((await syncMailbox()).counts).toMatchObject({ replies: 1 });
    expect((await getTimeline(f.agentCtx, id)).comments).toHaveLength(3);
  });

  it("erkennt die eigene Kopie im Posteingang und Unzustellbarkeitsberichte zu gesendeten E-Mails", async () => {
    const { ticket } = await ticketFromMail();
    await prisma.ticket.update({ where: { id: ticket.id }, data: { assigneeId: f.admin.id } });
    await addComment(f.agentCtx, ticket.id, publicReply("Antwort an eine falsche Adresse", { to: ["tippfehler@alpha.example"] }));
    await send();
    const sent = fake.sent[0]!;
    await prisma.notification.deleteMany();

    // Eigene Kopie (z. B. über eine Weiterleitung zurück ins Postfach): gleiche Message-ID → wird übergangen.
    fake.deliver({ from: fake.mailbox, subject: sent.subject, internetMessageId: sent.internetMessageId, html: sent.bodyHtml });
    // Abwesenheitsnotiz auf unsere E-Mail: aussortiert, die gesendete E-Mail bleibt „gesendet“.
    fake.deliver({ from: "tippfehler@alpha.example", subject: `Automatische Antwort: ${sent.subject}`, inReplyTo: sent.internetMessageId, html: "<p>Bin im Urlaub</p>", headers: { "Auto-Submitted": "auto-replied" } });
    expect((await syncMailbox()).counts).toMatchObject({ fetched: 1, ignored: 1, bounces: 0 });
    expect((await onlyOutbound()).status).toBe("SENT");

    // Unzustellbarkeitsbericht von Exchange.
    const ndr = fake.deliver({
      from: { address: "MicrosoftExchange329e71ec88ae4615bbc36ab6ce41109e@xperteer.example", name: "Microsoft Outlook" },
      subject: `Unzustellbar: ${sent.subject}`,
      inReplyTo: sent.internetMessageId,
      references: [sent.internetMessageId],
      html: "<p>Ihre Nachricht an tippfehler@alpha.example konnte nicht zugestellt werden.</p><p>550 5.1.10 RESOLVER.ADR.RecipientNotFound</p>",
      headers: { "Content-Type": "multipart/report; report-type=delivery-status; boundary=x", "Auto-Submitted": "auto-replied", "X-MS-Exchange-Message-Is-Ndr": "" },
    });
    expect((await syncMailbox()).counts).toMatchObject({ bounces: 1, tickets: 0, replies: 0 });
    const message = await onlyOutbound();
    expect(message.status).toBe("FAILED");
    expect(message.statusReason).toMatch(/^Unzustellbar: Unzustellbar: AW: Druckproblem/);
    expect(message.statusReason).toContain("550 5.1.10");
    const { comments, events } = await getTimeline(f.agentCtx, ticket.id);
    expect(comments.at(-1)).toMatchObject({ visibility: "INTERNAL", authorType: "SYSTEM" });
    expect(comments.at(-1)!.bodyHtml).toContain("Unzustellbarkeitsbericht");
    expect(comments.at(-1)!.bodyHtml).toContain("tippfehler@alpha.example");
    expect(comments.at(-1)!.mail).toMatchObject({ direction: "INBOUND" });
    expect(events.map((e) => e.action)).toContain("mail.delivery_failed");
    expect(await prisma.mailMessage.findFirstOrThrow({ where: { graphId: ndr.id } })).toMatchObject({ status: "IGNORED", ticketId: ticket.id });
    // Verfasser und Bearbeiter werden informiert.
    expect(await notificationsOf(f.agent.id)).toMatchObject([{ type: "MAIL_DELIVERY_FAILED", ticketId: ticket.id }]);
    expect(await notificationsOf(f.admin.id)).toMatchObject([{ type: "MAIL_DELIVERY_FAILED" }]);
    expect(await prisma.ticket.count()).toBe(1);

    // Erneut senden: gleiche Empfänger, gleicher Inhalt, neuer Entwurf.
    fake.hideSentForGets = 3; // die Kopie in „Gesendete Elemente“ erscheint verzögert
    await retryOutboundMail(f.agentCtx, message.id);
    await dispatchOutbox();
    expect(fake.sent).toHaveLength(2);
    expect(fake.sent[1]).toMatchObject({ to: ["tippfehler@alpha.example"], subject: sent.subject, bodyHtml: sent.bodyHtml });
    expect(fake.sent[1]!.internetMessageId).not.toBe(sent.internetMessageId);
    // Die Message-ID des ersten Versands gilt nicht mehr; die neue wird nachgetragen, sobald die Kopie abrufbar ist.
    expect(await onlyOutbound()).toMatchObject({ status: "SENT", graphId: fake.sent[1]!.id, internetMessageId: null });
    expect(await send(new Date(Date.now() + 2 * 60_000))).toMatchObject({ finalized: 1, sent: 0 });
    expect(await onlyOutbound()).toMatchObject({ status: "SENT", internetMessageId: fake.sent[1]!.internetMessageId });
    expect((await getTimeline(f.agentCtx, ticket.id)).events.map((e) => e.action)).toContain("mail.retry");
    // Die Antwort des Kunden auf die zweite E-Mail findet das Ticket über deren Message-ID.
    fake.deliver({ from: "anna@alpha.example", subject: "Danke", inReplyTo: fake.sent[1]!.internetMessageId, html: "<p>Jetzt angekommen</p>" });
    expect((await syncMailbox()).counts).toMatchObject({ replies: 1, tickets: 0 });
  });
});

describe("Interne Notizen verlassen das System nicht", () => {
  it("lehnt den E-Mail-Versand für interne Notizen und Kundennachrichten im Service ab", async () => {
    const { id } = await createTicket(f.agentCtx, ticketInput(f));
    const email = { send: true, to: ["anna@alpha.example"], cc: [] };
    await expect(addComment(f.agentCtx, id, createCommentSchema.parse({ kind: "INTERNAL_NOTE", bodyHtml: html("Nur intern"), email }))).rejects.toThrow(/Interne Notizen können nicht per E-Mail versendet werden/);
    await expect(addComment(f.agentCtx, id, createCommentSchema.parse({ kind: "CUSTOMER_MESSAGE", bodyHtml: html("Anruf"), email }))).rejects.toBeInstanceOf(ValidationError);
    expect(await prisma.comment.count({ where: { ticketId: id } })).toBe(1); // nichts gespeichert
    expect(await prisma.mailMessage.count()).toBe(0);
    // Ohne Versandwunsch bleibt die interne Notiz möglich – und erzeugt keine E-Mail.
    await addComment(f.agentCtx, id, createCommentSchema.parse({ kind: "INTERNAL_NOTE", bodyHtml: html("Nur intern"), email: { send: false, to: ["anna@alpha.example"] } }));
    await dispatchOutbox();
    await send();
    expect(await prisma.mailMessage.count()).toBe(0);
    expect(fake.requests).toHaveLength(0);
  });

  it("verhindert auf Datenbankebene jede ausgehende E-Mail, die nicht zu einer öffentlichen Antwort desselben Tickets gehört", async () => {
    const { id } = await createTicket(f.agentCtx, ticketInput(f));
    const other = await createTicket(f.agentCtx, ticketInput(f, { subject: "Anderes Ticket" }));
    const note = await addComment(f.agentCtx, id, createCommentSchema.parse({ kind: "INTERNAL_NOTE", bodyHtml: html("Streng intern") }));
    const reply = await addComment(f.agentCtx, id, publicReply("Öffentlich"));
    const secondReply = await addComment(f.agentCtx, id, publicReply("Auch öffentlich"));
    const mailbox = await prisma.mailbox.findFirstOrThrow();

    const insert = (commentId: string | null, ticketId: string | null, direction = "OUTBOUND", status = "QUEUED") =>
      prisma.$executeRaw`
        INSERT INTO "MailMessage" ("id", "mailboxId", "direction", "status", "fromAddress", "subject", "bodyHtml", "bodyText", "organizationId", "ticketId", "commentId", "updatedAt")
        VALUES (${`raw-${Math.random()}`}, ${mailbox.id}, ${direction}::"MailDirection", ${status}::"MailStatus", 'support@xperteer.example', 'x', 'x', 'x', ${f.orgA.id}, ${ticketId}, ${commentId}, now())`;

    // Direkter Schreibzugriff an der Service-Schicht vorbei:
    await expect(insert(note.id, id)).rejects.toThrow(/Interne Notizen können nicht per E-Mail versendet werden/);
    await expect(insert(null, id)).rejects.toThrow(/muss zu einer öffentlichen Antwort/);
    await expect(insert(null, null)).rejects.toThrow(/muss zu einer öffentlichen Antwort/);
    await expect(insert(reply.id, other.id)).rejects.toThrow(); // Nachricht gehört zu einem anderen Ticket (Fremdschlüssel)
    await expect(insert(reply.id, id, "OUTBOUND", "PROCESSED")).rejects.toThrow(/MailMessage_status_matches_direction/);
    await expect(insert(reply.id, id)).resolves.toBe(1);

    // Nachträgliches Umhängen auf die interne Notiz, Wechsel der Richtung oder der Sichtbarkeit scheitern ebenfalls.
    await expect(prisma.$executeRaw`UPDATE "MailMessage" SET "commentId" = ${note.id} WHERE "commentId" = ${reply.id}`).rejects.toThrow(/Interne Notizen können nicht per E-Mail versendet werden/);
    await expect(prisma.$executeRaw`UPDATE "Comment" SET "visibility" = 'INTERNAL' WHERE "id" = ${reply.id}`).rejects.toThrow(/Sichtbarkeit einer Nachricht kann nicht geändert werden/);
    // Eine eingegangene E-Mail darf an einer internen Systemnotiz hängen (Zustellbericht) – aber nie zur ausgehenden werden.
    await prisma.$executeRaw`
      INSERT INTO "MailMessage" ("id", "mailboxId", "direction", "status", "fromAddress", "subject", "bodyHtml", "bodyText", "organizationId", "ticketId", "commentId", "updatedAt")
      VALUES ('raw-inbound', ${mailbox.id}, 'INBOUND', 'IGNORED', 'mailer-daemon@x.example', 'x', 'x', 'x', ${f.orgA.id}, ${id}, ${note.id}, now())`;
    await expect(prisma.$executeRaw`UPDATE "MailMessage" SET "direction" = 'OUTBOUND', "status" = 'QUEUED' WHERE "id" = 'raw-inbound'`).rejects.toThrow(/Richtung einer E-Mail kann nicht geändert werden/);
    // Kundentrennung: Ticket und Kunde der E-Mail müssen zusammenpassen.
    await expect(
      prisma.$executeRaw`
        INSERT INTO "MailMessage" ("id", "mailboxId", "direction", "status", "fromAddress", "subject", "bodyHtml", "bodyText", "organizationId", "ticketId", "commentId", "updatedAt")
        VALUES ('raw-foreign', ${mailbox.id}, 'OUTBOUND', 'QUEUED', 'x@x.example', 'x', 'x', 'x', ${f.orgB.id}, ${id}, ${secondReply.id}, now())`,
    ).rejects.toThrow();
    await expect(
      prisma.$executeRaw`
        INSERT INTO "MailMessage" ("id", "mailboxId", "direction", "status", "fromAddress", "subject", "bodyHtml", "bodyText", "ticketId", "updatedAt")
        VALUES ('raw-noorg', ${mailbox.id}, 'INBOUND', 'PROCESSED', 'x@x.example', 'x', 'x', 'x', ${id}, now())`,
    ).rejects.toThrow(/MailMessage_ticket_requires_organization/);

    // Übrig bleibt allein die eine zulässige ausgehende E-Mail.
    expect(await outbound()).toMatchObject([{ commentId: reply.id, ticketId: id, status: "QUEUED" }]);
  });

  it("zusammengeführte Tickets nehmen ihre E-Mails mit; die Regeln gelten weiter", async () => {
    const source = await createTicket(f.agentCtx, ticketInput(f, { subject: "Quelle" }));
    const target = await createTicket(f.agentCtx, ticketInput(f, { subject: "Ziel" }));
    await addComment(f.agentCtx, source.id, publicReply("Antwort im Quellticket", { to: ["anna@alpha.example"], cc: ["chef@alpha.example"] }));
    await prisma.ticket.update({ where: { id: target.id }, data: { ccEmails: ["einkauf@alpha.example"] } });
    await mergeTickets(f.agentCtx, source.id, target.id);
    const message = await onlyOutbound();
    expect(message.ticketId).toBe(target.id);
    expect((await getTicket(f.agentCtx, target.id)).ccEmails).toEqual(["einkauf@alpha.example", "chef@alpha.example"]);
    await send();
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]!.subject).toBe(`Quelle [SD-${source.number}]`); // vorgemerkter Stand bleibt unverändert
  });
});

describe("E-Mail-Versand: Eingaben", () => {
  it("prüft Empfänger, bevor etwas gespeichert wird", async () => {
    const { id } = await createTicket(f.agentCtx, ticketInput(f));
    const attempt = (to: string[], cc: string[] = []) => addComment(f.agentCtx, id, { kind: "PUBLIC_REPLY", bodyHtml: html("x"), attachmentIds: [], email: { send: true, to, cc } });
    await expect(attempt([])).rejects.toThrow(/mindestens ein Empfänger/);
    await expect(attempt(["kein-at-zeichen"])).rejects.toThrow(/keine gültige E-Mail-Adresse/);
    await expect(attempt(["anna@alpha.example"], ["a b@c.de"])).rejects.toBeInstanceOf(ValidationError);
    await expect(attempt([fake.mailbox.toUpperCase()])).rejects.toThrow(/Support-Postfach selbst/);
    await expect(attempt(Array.from({ length: 11 }, (_, i) => `p${i}@alpha.example`))).rejects.toThrow(/Höchstens 10/);
    await expect(attempt(["anna@alpha.example"], Array.from({ length: 21 }, (_, i) => `c${i}@alpha.example`))).rejects.toThrow(/Höchstens 20/);
    expect(await prisma.comment.count({ where: { ticketId: id } })).toBe(1);
    expect(await prisma.mailMessage.count()).toBe(0);
    // Das Schema der API lehnt ungültige Adressen bereits beim Einlesen ab.
    expect(createCommentSchema.safeParse({ kind: "PUBLIC_REPLY", bodyHtml: "<p>x</p>", email: { send: true, to: ["kaputt"] } }).success).toBe(false);
    expect(createCommentSchema.parse({ kind: "PUBLIC_REPLY", bodyHtml: "<p>x</p>", email: { send: true, to: [" Anna@Alpha.example ", "anna@alpha.example"] } }).email).toEqual({ send: true, to: ["anna@alpha.example"], cc: [] });
  });

  it("lehnt zu große Anhänge beim Speichern ab statt später beim Senden", async () => {
    pointAppAtFakeGraph(fake, { MAIL_MAX_ATTACHMENTS_MB: "1" });
    const { id } = await createTicket(f.agentCtx, ticketInput(f));
    const a = await uploadAttachment(f.agentCtx, { ticketRef: id, fileName: "a.bin", data: Buffer.alloc(700_000, 1) });
    const b = await uploadAttachment(f.agentCtx, { ticketRef: id, fileName: "b.bin", data: Buffer.alloc(700_000, 2) });
    await expect(addComment(f.agentCtx, id, publicReply("zu groß", { to: ["anna@alpha.example"] }, { attachmentIds: [a.id, b.id] }))).rejects.toThrow(/zusammen 1,3 MB groß; per E-Mail lassen sich höchstens 1 MB senden/);
    expect(await prisma.mailMessage.count()).toBe(0);
    expect(await prisma.attachment.count({ where: { commentId: null } })).toBe(2); // Uploads bleiben für einen neuen Versuch erhalten
    await expect(addComment(f.agentCtx, id, publicReply("ohne E-Mail", undefined, { attachmentIds: [a.id, b.id] }))).resolves.toMatchObject({ mailMessageId: null });
  });

  it("lehnt den Versand ab, wenn die E-Mail-Anbindung ausgeschaltet ist – ohne sie bleibt alles wie in Phase 1", async () => {
    disableMail();
    const { id } = await createTicket(f.agentCtx, ticketInput(f));
    await expect(addComment(f.agentCtx, id, publicReply("per Mail", { to: ["anna@alpha.example"] }))).rejects.toBeInstanceOf(MailDisabledError);
    expect(await prisma.comment.count({ where: { ticketId: id } })).toBe(1);
    await expect(addComment(f.agentCtx, id, publicReply("ohne Mail"))).resolves.toMatchObject({ visibility: "PUBLIC", mailMessageId: null });
    // Die Jobs tun nichts und sprechen nicht mit Graph.
    fake.resetLog();
    const tokens = fake.tokenRequests;
    expect(await syncMailbox()).toEqual({ state: "disabled", counts: { fetched: 0, tickets: 0, replies: 0, forwardReplies: 0, unassigned: 0, ignored: 0, bounces: 0, failed: 0, retried: 0 } });
    expect(await sendQueuedMail()).toEqual({ state: "disabled", counts: { sent: 0, failed: 0, retrying: 0, waiting: 0, finalized: 0 } });
    expect((await dispatchOutbox()).failed).toBe(0);
    expect(fake.requests).toHaveLength(0);
    expect(fake.tokenRequests).toBe(tokens);
    await expect(retryOutboundMail(f.agentCtx, "egal")).rejects.toBeInstanceOf(MailDisabledError);
  });
});

describe("E-Mail-Versand: Wiederaufsetzen ohne doppelten Versand", () => {
  async function queued(to = "anna@alpha.example") {
    const { id } = await createTicket(f.agentCtx, ticketInput(f));
    const comment = await addComment(f.agentCtx, id, publicReply("Wichtige Antwort", { to: [to] }));
    return { ticketId: id, messageId: comment.mailMessageId! };
  }

  it("sendet nicht erneut, wenn der Versand gelang, die Bestätigung aber verloren ging", async () => {
    const { messageId } = await queued();
    // Graph führt „send“ aus, die Antwort erreicht uns nicht mehr (Verbindungsabbruch bzw. Absturz danach).
    fake.failNext({ method: "POST", path: /\/send$/, status: 0, dropAfterEffect: true });
    const t0 = new Date();
    expect(await send(t0)).toMatchObject({ sent: 0, retrying: 1 });
    expect(fake.sent).toHaveLength(1);
    let message = await prisma.mailMessage.findUniqueOrThrow({ where: { id: messageId } });
    expect(message).toMatchObject({ status: "SENDING", attempts: 1, graphId: fake.sent[0]!.id });
    expect(message.sendRequestedAt).not.toBeNull();
    expect(message.lastError).toMatch(/nicht erreichbar/);

    // Nächster Versuch: Die Nachricht ist kein Entwurf mehr → nur noch festhalten.
    expect(await send(new Date(t0.getTime() + 61_000))).toMatchObject({ sent: 1 });
    expect(fake.sent).toHaveLength(1);
    expect(fake.requestsMatching("POST", /\/send$/)).toHaveLength(1);
    message = await prisma.mailMessage.findUniqueOrThrow({ where: { id: messageId } });
    expect(message).toMatchObject({ status: "SENT", internetMessageId: fake.sent[0]!.internetMessageId, lastError: null });
    expect(await notificationsOf(f.agent.id)).toHaveLength(0);
  });

  it("verwendet nach einem Abbruch denselben Entwurf weiter und hinterlässt keine doppelten Anhänge", async () => {
    const { id } = await createTicket(f.agentCtx, ticketInput(f));
    const file = await uploadAttachment(f.agentCtx, { ticketRef: id, fileName: "a.txt", data: Buffer.from("Anhang") });
    await addComment(f.agentCtx, id, publicReply("Mit Anhang", { to: ["anna@alpha.example"] }, { attachmentIds: [file.id] }));
    // Abbruch nach dem Anhängen, vor dem Senden.
    fake.failNext({ method: "POST", path: /\/send$/, status: 503, times: 10 });
    const t0 = new Date();
    expect(await send(t0)).toMatchObject({ retrying: 1 });
    expect(fake.drafts()).toHaveLength(1);
    const draftId = fake.drafts()[0]!.id;
    fake.clearFailures();
    // Zu früh (innerhalb der Schonfrist nach der Sendeanforderung): abwarten statt anfassen.
    await prisma.mailMessage.updateMany({ data: { nextAttemptAt: t0 } });
    expect(await send(new Date(t0.getTime() + 30_000))).toMatchObject({ waiting: 1, sent: 0 });
    expect(await send(new Date(t0.getTime() + 3 * 60_000))).toMatchObject({ sent: 1 });
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]).toMatchObject({ id: draftId, attachments: [{ name: "a.txt", size: 6, contentType: "text/plain" }] });
    expect(fake.requestsMatching("POST", /\/messages$/)).toHaveLength(1); // kein zweiter Entwurf
  }, 60_000);

  it("legt einen neuen Entwurf an, wenn der alte vor dem Senden gelöscht wurde, und wartet auf die verzögerte Kopie in „Gesendete Elemente“", async () => {
    const { messageId } = await queued();
    fake.failNext({ method: "PATCH", path: /\/messages\/[^/]+$/, status: 503, times: 10 });
    const t0 = new Date();
    expect(await send(t0)).toMatchObject({ retrying: 1 });
    const orphan = fake.drafts()[0]!;
    fake.remove(orphan.id); // jemand löscht den Entwurf in Outlook
    fake.clearFailures();
    fake.hideSentForGets = 3; // Kopie erscheint erst nach einigen Abrufen (die drei sofortigen Versuche gehen leer aus)
    expect(await send(new Date(t0.getTime() + 61_000))).toMatchObject({ sent: 1, finalized: 0 });
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]!.id).not.toBe(orphan.id);
    let message = await prisma.mailMessage.findUniqueOrThrow({ where: { id: messageId } });
    expect(message).toMatchObject({ status: "SENT", internetMessageId: null });
    // Späterer Lauf trägt Message-ID und Unterhaltung nach – ohne erneut zu senden.
    expect(await send(new Date(t0.getTime() + 3 * 60_000))).toMatchObject({ finalized: 1, sent: 0 });
    message = await prisma.mailMessage.findUniqueOrThrow({ where: { id: messageId } });
    expect(message).toMatchObject({ status: "SENT", internetMessageId: fake.sent[0]!.internetMessageId, nextAttemptAt: null });
    expect(fake.sent).toHaveLength(1);
  }, 60_000);

  it("sendet nicht doppelt, wenn Graph die Sendeanforderung ausführt, aber einen Fehler meldet", async () => {
    // Fall 1: Die Nachricht wurde angenommen, die Antwort lautet dennoch 503 (z. B. von einem vorgeschalteten Gateway).
    const first = await queued();
    fake.failNext({ method: "POST", path: /\/send$/, status: 503, afterEffect: true, times: 5 });
    const t0 = new Date();
    expect(await send(t0)).toMatchObject({ sent: 0, retrying: 1 });
    expect(fake.sent).toHaveLength(1);
    expect(fake.requestsMatching("POST", /\/send$/)).toHaveLength(1); // keine Wiederholung innerhalb des Aufrufs
    expect(await prisma.mailMessage.findUniqueOrThrow({ where: { id: first.messageId } })).toMatchObject({ status: "SENDING", graphId: fake.sent[0]!.id });
    fake.clearFailures();
    expect(await send(new Date(t0.getTime() + 61_000))).toMatchObject({ sent: 1 });
    expect(fake.sent).toHaveLength(1);
    expect(await prisma.mailMessage.findUniqueOrThrow({ where: { id: first.messageId } })).toMatchObject({ status: "SENT", internetMessageId: fake.sent[0]!.internetMessageId });

    // Fall 2: Graph meldet auf die Sendeanforderung „nicht gefunden“, obwohl die Nachricht gesendet wurde. Das darf
    // nicht als „Entwurf gelöscht“ gelten – sonst entstünde ein neuer Entwurf und der Kunde erhielte die E-Mail zweimal.
    fake.sent.length = 0;
    fake.resetLog();
    const second = await queued();
    fake.failNext({ method: "POST", path: /\/send$/, status: 404, code: "ErrorItemNotFound", afterEffect: true });
    const t1 = new Date(t0.getTime() + 10 * 60_000);
    expect(await send(t1)).toMatchObject({ sent: 0, retrying: 1 });
    expect(fake.sent).toHaveLength(1);
    const row = await prisma.mailMessage.findUniqueOrThrow({ where: { id: second.messageId } });
    expect(row).toMatchObject({ status: "SENDING", graphId: fake.sent[0]!.id });
    expect(row.sendRequestedAt).not.toBeNull();
    expect(await send(new Date(t1.getTime() + 61_000))).toMatchObject({ sent: 1 });
    expect(fake.sent).toHaveLength(1);
    expect(fake.requestsMatching("POST", /\/messages$/)).toHaveLength(1); // kein zweiter Entwurf
    expect(await prisma.mailMessage.findUniqueOrThrow({ where: { id: second.messageId } })).toMatchObject({ status: "SENT" });
    expect(await notificationsOf(f.agent.id)).toHaveLength(0);
  });

  it("verwirft den eigenen Entwurf, wenn inzwischen ein anderer Lauf den Versand übernommen hat", async () => {
    const { messageId } = await queued();
    // Während dieser Lauf seinen Entwurf anlegt, hat ein zweiter Prozess (z. B. nach dem Verlust der Datenbanksperre)
    // bereits einen eigenen Entwurf festgehalten und den Versand angefordert.
    fake.onNext({ method: "POST", path: /\/messages$/ }, async () => {
      await prisma.mailMessage.update({ where: { id: messageId }, data: { status: "SENDING", graphId: "AAkALg-entwurf-des-anderen-laufs", sendRequestedAt: new Date() } });
    });
    expect(await send()).toMatchObject({ sent: 0, failed: 0, retrying: 0 });
    expect(fake.sent).toHaveLength(0);
    expect(fake.requestsMatching("POST", /\/send$/)).toHaveLength(0);
    expect(fake.drafts()).toHaveLength(0); // der überzählige Entwurf wurde wieder gelöscht
    expect(await prisma.mailMessage.findUniqueOrThrow({ where: { id: messageId } })).toMatchObject({ status: "SENDING", graphId: "AAkALg-entwurf-des-anderen-laufs", attempts: 0 });
  });

  it("„Erneut senden“ nach unklarem Ausgang sendet nicht doppelt, wenn die Nachricht doch gesendet wurde", async () => {
    const { messageId } = await queued();
    // Senden gelingt, die Bestätigung geht verloren – und die Kopie in „Gesendete Elemente“ bleibt lange unsichtbar.
    fake.failNext({ method: "POST", path: /\/send$/, status: 0, dropAfterEffect: true });
    fake.hideSentForGets = 3;
    const t0 = new Date();
    expect(await send(t0)).toMatchObject({ retrying: 1 });
    expect(await send(new Date(t0.getTime() + 61_000))).toMatchObject({ waiting: 1 });
    expect(await send(new Date(t0.getTime() + 5 * 60_000))).toMatchObject({ waiting: 1 });
    expect(await send(new Date(t0.getTime() + 16 * 60_000))).toMatchObject({ failed: 1 });
    expect(await prisma.mailMessage.findUniqueOrThrow({ where: { id: messageId } })).toMatchObject({ status: "FAILED" });
    expect(fake.sent).toHaveLength(1);

    // Der Mitarbeiter klickt auf „Erneut senden“: Der bekannte Entwurf wird zuerst geprüft – er wurde gesendet.
    await retryOutboundMail(f.agentCtx, messageId);
    expect(await send(new Date(t0.getTime() + 20 * 60_000))).toMatchObject({ sent: 1 });
    expect(fake.sent).toHaveLength(1);
    expect(fake.requestsMatching("POST", /\/send$/)).toHaveLength(1);
    expect(await prisma.mailMessage.findUniqueOrThrow({ where: { id: messageId } })).toMatchObject({ status: "SENT", internetMessageId: fake.sent[0]!.internetMessageId, lastError: null });

    // Ein dauerhaft abgelehnter Entwurf wird beim erneuten Senden weiterverwendet – es bleibt kein verwaister Entwurf zurück.
    const invalid = await queued("niemand@invalid.example");
    expect(await send(new Date(t0.getTime() + 21 * 60_000))).toMatchObject({ failed: 1 });
    expect(fake.drafts()).toHaveLength(1);
    await retryOutboundMail(f.agentCtx, invalid.messageId);
    expect(await send(new Date(t0.getTime() + 22 * 60_000))).toMatchObject({ failed: 1 });
    expect(fake.drafts()).toHaveLength(1);
  }, 60_000);

  it("sendet im Zweifel nicht doppelt: unauffindbare Nachricht nach Sendeanforderung führt zu einem klaren Fehler", async () => {
    const { messageId } = await queued();
    const t0 = new Date();
    // Zustand nach einem Absturz: Entwurf bekannt, Senden angefordert, Nachricht im Postfach nicht auffindbar.
    await prisma.mailMessage.update({ where: { id: messageId }, data: { status: "SENDING", graphId: "AAkALg-nicht-vorhanden", sendRequestedAt: t0 } });
    expect(await send(new Date(t0.getTime() + 60_000))).toMatchObject({ waiting: 1, sent: 0 });
    expect(await send(new Date(t0.getTime() + 5 * 60_000))).toMatchObject({ waiting: 1, sent: 0 });
    expect(await send(new Date(t0.getTime() + 16 * 60_000))).toMatchObject({ failed: 1, sent: 0 });
    const message = await prisma.mailMessage.findUniqueOrThrow({ where: { id: messageId } });
    expect(message.status).toBe("FAILED");
    expect(message.statusReason).toMatch(/Ob sie zugestellt wurde, ist unklar/);
    expect(fake.sent).toHaveLength(0);
    expect(fake.requestsMatching("POST", /.*/)).toHaveLength(0); // kein Entwurf, kein Versand
    expect(await notificationsOf(f.agent.id)).toMatchObject([{ type: "MAIL_DELIVERY_FAILED", title: "E-Mail konnte nicht gesendet werden" }]);
  });

  it("wiederholt vorübergehende Fehler mit wachsender Wartezeit und meldet das endgültige Scheitern dem Verfasser", async () => {
    const { ticketId, messageId } = await queued();
    fake.failNext({ method: "POST", path: /\/messages$/, status: 503, times: 1000 });
    let now = new Date();
    const waits: number[] = [];
    for (let attempt = 1; attempt <= 4; attempt++) {
      expect(await send(now)).toMatchObject({ retrying: 1, failed: 0 });
      const row = await prisma.mailMessage.findUniqueOrThrow({ where: { id: messageId } });
      expect(row).toMatchObject({ status: "QUEUED", attempts: attempt });
      expect(row.statusReason).toMatch(new RegExp(`Versuch ${attempt} von 5 fehlgeschlagen: Microsoft Graph ist vorübergehend nicht verfügbar \\(503`));
      waits.push((row.nextAttemptAt!.getTime() - now.getTime()) / 60_000);
      // Vor Ablauf der Wartezeit passiert nichts.
      expect(await send(new Date(row.nextAttemptAt!.getTime() - 1000))).toMatchObject({ retrying: 0, failed: 0, sent: 0 });
      now = row.nextAttemptAt!;
    }
    expect(waits).toEqual([1, 5, 15, 60]);
    expect(await send(now)).toMatchObject({ failed: 1 });
    const failed = await prisma.mailMessage.findUniqueOrThrow({ where: { id: messageId } });
    expect(failed).toMatchObject({ status: "FAILED", attempts: 5, nextAttemptAt: null });
    expect(failed.statusReason).toMatch(/^Versand fehlgeschlagen: .*nach 5 Versuchen aufgegeben/);
    expect(await notificationsOf(f.agent.id)).toMatchObject([{ type: "MAIL_DELIVERY_FAILED", ticketId }]);
    expect((await getTimeline(f.agentCtx, ticketId)).comments.at(-1)!.mail).toMatchObject({ direction: "OUTBOUND", status: "FAILED", attempts: 5 });
    expect(fake.sent).toHaveLength(0);

    // Erneut senden – nur fehlgeschlagene E-Mails, nur mit Schreibzugriff auf das Ticket.
    fake.clearFailures();
    await expect(retryOutboundMail(f.restrictedCtx, messageId)).resolves.toMatchObject({ status: "QUEUED" }); // Kunde A: erlaubt
    await expect(retryOutboundMail(f.agentCtx, messageId)).rejects.toBeInstanceOf(ConflictError); // nicht mehr fehlgeschlagen
    expect(await send()).toMatchObject({ sent: 1 });
    expect(fake.sent).toHaveLength(1);
    await expect(retryOutboundMail(f.agentCtx, messageId)).rejects.toBeInstanceOf(ConflictError);
  }, 120_000);

  it("bricht bei dauerhaften Fehlern sofort ab (ungültiger Empfänger, fehlende Berechtigung)", async () => {
    const invalid = await queued("niemand@invalid.example");
    expect(await send()).toMatchObject({ failed: 1, retrying: 0 });
    let row = await prisma.mailMessage.findUniqueOrThrow({ where: { id: invalid.messageId } });
    expect(row).toMatchObject({ status: "FAILED", attempts: 1 });
    expect(row.statusReason).toMatch(/Microsoft Graph hat die Anfrage abgelehnt \(400 ErrorInvalidRecipients\)/);

    const denied = await queued();
    fake.forbidden = true;
    expect(await send()).toMatchObject({ failed: 1 });
    row = await prisma.mailMessage.findUniqueOrThrow({ where: { id: denied.messageId } });
    expect(row.status).toBe("FAILED");
    expect(row.statusReason).toMatch(/keinen Zugriff auf das Postfach/);
    expect(fake.sent).toHaveLength(0);
    expect(await notificationsOf(f.agent.id)).toHaveLength(2);
  });

  it("erkennt Unzustellbarkeitsberichte ohne Verweis über die Unterhaltung und lässt einen laufenden Versand unberührt", async () => {
    const { ticketId, messageId } = await queued("tippfehler@alpha.example");
    expect(await send()).toMatchObject({ sent: 1 });
    const sent = fake.sent[0]!;
    await prisma.notification.deleteMany();
    // Bericht eines fremden Mailservers: kein In-Reply-To, aber dieselbe Exchange-Unterhaltung und ein Systemabsender.
    fake.deliver({ from: "MAILER-DAEMON@mx.fremd.example", subject: "Undelivered Mail Returned to Sender", conversationId: sent.conversationId, text: "550 5.1.1 User unknown", headers: { "Return-Path": "<>" } });
    // Zustellbestätigungen und Verzögerungshinweise sind keine Fehlschläge.
    fake.deliver({ from: "postmaster@mx.fremd.example", subject: "Delivery delayed: Wichtige Antwort", conversationId: sent.conversationId, text: "wird weiter versucht", headers: { "Return-Path": "<>", "Content-Type": "multipart/report; report-type=delivery-status" } });
    expect((await syncMailbox()).counts).toMatchObject({ bounces: 1, ignored: 1, tickets: 0, replies: 0, unassigned: 0 });
    expect(await prisma.mailMessage.findUniqueOrThrow({ where: { id: messageId } })).toMatchObject({ status: "FAILED" });
    expect(await notificationsOf(f.agent.id)).toMatchObject([{ type: "MAIL_DELIVERY_FAILED", ticketId }]);

    // Ein Bericht zu einem früheren Versand trifft ein, während die E-Mail bereits erneut im Versand ist: Status bleibt.
    await retryOutboundMail(f.agentCtx, messageId);
    fake.deliver({ from: "MAILER-DAEMON@mx.fremd.example", subject: "Undelivered Mail Returned to Sender", inReplyTo: sent.internetMessageId, text: "550 5.1.1 User unknown", headers: { "X-Failed-Recipients": "tippfehler@alpha.example" } });
    // (Die Message-ID des ersten Versands gilt nach „Erneut senden“ nicht mehr – der Bericht findet keine gesendete E-Mail.)
    expect((await syncMailbox()).counts).toMatchObject({ bounces: 0, ignored: 1 });
    expect(await prisma.mailMessage.findUniqueOrThrow({ where: { id: messageId } })).toMatchObject({ status: "QUEUED" });
    expect(await prisma.ticket.count()).toBe(1);
  });

  it("gibt vorgemerkte E-Mails eines nicht mehr angebundenen Postfachs auf, statt sie über ein anderes Postfach zu senden", async () => {
    const { ticketId, messageId } = await queued();
    // Die Konfiguration zeigt inzwischen auf ein anderes Postfach.
    pointAppAtFakeGraph(fake, { MAIL_MAILBOX: "helpdesk@xperteer.example" });
    const result = await sendQueuedMail();
    expect(result).toMatchObject({ state: "ok", counts: { failed: 1, sent: 0 } });
    expect(fake.sent).toHaveLength(0);
    expect(fake.requestsMatching("POST", /.*/)).toHaveLength(0);
    const row = await prisma.mailMessage.findUniqueOrThrow({ where: { id: messageId } });
    expect(row.status).toBe("FAILED");
    expect(row.statusReason).toMatch(/nicht mehr angebunden \(aktuell: helpdesk@xperteer\.example\)/);
    expect(await notificationsOf(f.agent.id)).toMatchObject([{ type: "MAIL_DELIVERY_FAILED", ticketId }]);
    // Für das neue Postfach entsteht eine eigene Zeile; ältere Nachrichten werden nie importiert.
    const mailboxes = await prisma.mailbox.findMany({ orderBy: { createdAt: "asc" } });
    expect(mailboxes.map((m) => m.address)).toEqual([fake.mailbox, "helpdesk@xperteer.example"]);
    expect(mailboxes[1]!.syncFromAt.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it("schützt fremde Kunden: kein erneutes Senden außerhalb des eigenen Kundenumfangs", async () => {
    const t = await createTicket(f.adminCtx, ticketInput(f, { organizationId: f.orgB.id, contactId: f.contactB.id }));
    const comment = await addComment(f.adminCtx, t.id, publicReply("Vertraulich für Beta", { to: ["bernd@beta.example"] }));
    await prisma.mailMessage.update({ where: { id: comment.mailMessageId! }, data: { status: "FAILED" } });
    await expect(retryOutboundMail(f.restrictedCtx, comment.mailMessageId!)).rejects.toBeInstanceOf(NotFoundError);
    await expect(retryOutboundMail(f.restrictedCtx, "gibt-es-nicht")).rejects.toBeInstanceOf(NotFoundError);
    expect((await prisma.mailMessage.findUniqueOrThrow({ where: { id: comment.mailMessageId! } })).status).toBe("FAILED");
  });
});
