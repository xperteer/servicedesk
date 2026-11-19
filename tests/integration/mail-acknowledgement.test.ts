import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { ValidationError } from "@/lib/errors";
import { ACKNOWLEDGEMENT_INTERVAL_MINUTES, DEFAULT_ACKNOWLEDGEMENT_HTML } from "@/modules/mail/acknowledgement";
import { getMailSettings, updateMailSettings } from "@/modules/mail/admin";
import { syncMailbox } from "@/modules/mail/inbound";
import { listOutboundMessages, sendQueuedMail, setOutboundSleep } from "@/modules/mail/outbound";
import { assignMailSchema } from "@/modules/mail/schemas";
import { assignMailMessage, getMailMessage, reprocessMailMessage } from "@/modules/mail/triage";
import { getTicket, getTimeline, updateTicket } from "@/modules/tickets/service";
import { dispatchOutbox } from "@/worker/jobs";
import type { FakeGraph } from "../support/fake-graph";
import { seedFixtures, type Fixtures } from "./helpers";
import { createMailbox, notificationsOf, startFakeGraph, stopFakeGraph } from "./mail-helpers";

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
const acknowledgements = () => prisma.mailMessage.findMany({ where: { direction: "OUTBOUND", isAcknowledgement: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
const enable = (html = DEFAULT_ACKNOWLEDGEMENT_HTML) => updateMailSettings(f.adminCtx, { acknowledgementEnabled: true, acknowledgementHtml: html });
const ticketOf = async (graphId: string) => (await prisma.mailMessage.findFirstOrThrow({ where: { graphId } })).ticketId!;

describe("Eingangsbestätigung", () => {
  it("ist ausgeschaltet, bis ein Administrator sie einschaltet", async () => {
    const settings = await getMailSettings(f.adminCtx);
    expect(settings.acknowledgement).toMatchObject({ enabled: false, bodyHtml: null, defaultBodyHtml: DEFAULT_ACKNOWLEDGEMENT_HTML, intervalMinutes: ACKNOWLEDGEMENT_INTERVAL_MINUTES });
    expect(settings.acknowledgement.example.subject).toBe("AW: Lieferschein wird nicht gedruckt [SD-1042]");

    fake.deliver({ from: { address: "anna@alpha.example", name: "Anna Albrecht" }, subject: "Druckproblem", html: "<p>Hallo</p>" });
    expect(await sync()).toMatchObject({ tickets: 1 });
    expect(await prisma.mailMessage.count({ where: { direction: "OUTBOUND" } })).toBe(0);
  });

  it("bestätigt ein neues Ticket aus einer E-Mail – als Nachricht des Systems, die nicht als Antwort zählt", async () => {
    await enable("<p>Guten Tag {{contact.name}},</p><p>Ihr Anliegen „{{ticket.subject}}“ hat die Nummer <strong>{{ticket.number}}</strong>.</p>");
    const inbound = fake.deliver({
      from: { address: "Anna@Alpha.example", name: "Anna Albrecht" },
      to: [fake.mailbox],
      cc: ["chef@alpha.example"],
      subject: "Druck <b>fett</b> & Co",
      html: "<p>Der Lieferschein wird nicht gedruckt.</p>",
    });
    expect(await sync()).toMatchObject({ tickets: 1 });
    const ticketId = await ticketOf(inbound.id);

    const [ack] = await acknowledgements();
    expect(ack).toMatchObject({ status: "QUEUED", ticketId, organizationId: f.orgA.id, fromAddress: fake.mailbox });
    // Nur an den Absender – nicht an die Empfänger in CC.
    expect(ack!.toRecipients).toEqual([{ address: "anna@alpha.example", name: "Anna Albrecht" }]);
    expect(ack!.ccRecipients).toEqual([]);
    const ticket = await getTicket(f.adminCtx, ticketId);
    expect(ack!.subject).toBe(`AW: Druck <b>fett</b> & Co [SD-${ticket.number}]`);
    // Platzhalter mit maskierten Werten – der Betreff des Kunden kann kein Markup einschleusen.
    expect(ack!.bodyHtml).toContain("Guten Tag Anna Albrecht,");
    expect(ack!.bodyHtml).toContain("Druck &lt;b&gt;fett&lt;/b&gt; &amp; Co");
    expect(ack!.bodyHtml).toContain(`<strong>SD-${ticket.number}</strong>`);

    // Keine Antwort eines Mitarbeiters: Status, erste Reaktion, letzte Antwort und Bearbeiter bleiben unverändert.
    expect(ticket).toMatchObject({ status: "NEW", firstRespondedAt: null, lastAgentReplyAt: null });
    expect(ticket.assignee).toBeNull();
    expect(ticket.firstResponseDueAt).not.toBeNull();

    const timeline = await getTimeline(f.adminCtx, ticketId);
    expect(timeline.comments.map((c) => [c.authorType, c.visibility])).toEqual([
      ["CONTACT", "PUBLIC"],
      ["SYSTEM", "PUBLIC"],
    ]);
    const comment = timeline.comments[1]!;
    expect(comment.mail).toMatchObject({ direction: "OUTBOUND", acknowledgement: true, status: "QUEUED", messageId: ack!.id });
    // Die E-Mail trägt zusätzlich die Markierung für den Logo-Kopf; im Ticket steht der Text ohne.
    expect(ack!.bodyHtml).toBe(`<span data-type="sd-brand"></span>${comment.bodyHtml}`);
    // Der Standardtext steht nicht im Suchindex.
    expect(await prisma.searchDocument.count({ where: { sourceId: comment.id } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: "mail.acknowledge", entityId: ack!.id, actorType: "WORKER" } })).toBe(1);

    // Versand über das Outbox-Ereignis: Antwort auf die eingegangene E-Mail, mit Bitte um keine automatische Antwort.
    expect(fake.sent).toHaveLength(0);
    expect((await dispatchOutbox()).failed).toBe(0);
    expect(fake.sent).toHaveLength(1);
    const sent = fake.sent[0]!;
    expect(sent).toMatchObject({ to: ["anna@alpha.example"], cc: [], bcc: [], replyToId: inbound.id, inReplyTo: inbound.internetMessageId, conversationId: inbound.conversationId });
    expect(sent.headers).toContainEqual({ name: "x-auto-response-suppress", value: "All" });
    expect(sent.headers).toContainEqual({ name: "x-servicedesk-message", value: ack!.id });
    expect(sent.bodyHtml).toContain("Guten Tag Anna Albrecht,");
    expect(sent.bodyHtml).not.toContain("Der Lieferschein wird nicht gedruckt");
    expect((await acknowledgements())[0]).toMatchObject({ status: "SENT", graphId: sent.id });

    // Im Ausgang und in der Detailansicht als Eingangsbestätigung erkennbar.
    expect((await listOutboundMessages(f.adminCtx, { status: "SENT", limit: 10 })).items[0]).toMatchObject({ id: ack!.id, acknowledgement: true });
    expect(await getMailMessage(f.adminCtx, ack!.id)).toMatchObject({ direction: "OUTBOUND", acknowledgement: true });

    // Die Antwort des Kunden auf die Bestätigung landet im selben Ticket – und löst keine weitere Bestätigung aus.
    fake.deliver({ from: "anna@alpha.example", subject: `AW: ${sent.subject}`, html: "<p>Danke!</p>", inReplyTo: sent.internetMessageId, references: [sent.internetMessageId] });
    expect(await sync()).toMatchObject({ replies: 1, tickets: 0 });
    expect(await acknowledgements()).toHaveLength(1);
  });

  it("bestätigt keine Antworten, keine nicht zugeordneten Absender und keine automatischen Nachrichten", async () => {
    await enable();
    const first = fake.deliver({ from: "anna@alpha.example", subject: "Schnittstelle", html: "<p>Fehler 500</p>" });
    await sync();
    expect(await acknowledgements()).toHaveLength(1);
    const ticket = await getTicket(f.adminCtx, await ticketOf(first.id));

    // Antwort mit Ticketnummer im Betreff (gleicher Kunde) → Kundennachricht, keine Bestätigung.
    fake.deliver({ from: "berta@alpha.example", subject: `Nachtrag [SD-${ticket.number}]`, html: "<p>Noch ein Detail</p>" });
    // Unbekannter Absender → „Nicht zugeordnet“, keine Bestätigung (sonst würde Spam beantwortet).
    const unknown = fake.deliver({ from: "fremd@unbekannt.example", subject: "Anfrage", html: "<p>Hallo</p>" });
    // Abwesenheitsnotiz eines bekannten Kunden → aussortiert, keine Bestätigung.
    const autoReply = fake.deliver({ from: "anna@alpha.example", subject: "Abwesend: Schnittstelle", html: "<p>Bin im Urlaub</p>", headers: { "Auto-Submitted": "auto-replied" } });
    // 61 Minuten später, damit nicht die Begrenzung je Adresse greift.
    const counts = await sync(new Date(Date.now() + 61 * 60_000));
    expect(counts).toMatchObject({ replies: 1, unassigned: 1, ignored: 1, tickets: 0 });
    expect(await acknowledgements()).toHaveLength(1);

    // Zuordnung von Hand: Der Mitarbeiter kümmert sich selbst – keine automatische Bestätigung.
    const unassigned = await prisma.mailMessage.findFirstOrThrow({ where: { graphId: unknown.id } });
    await assignMailMessage(f.adminCtx, unassigned.id, assignMailSchema.parse({ organizationId: f.orgA.id, newContact: { lastName: "Fremd" } }));
    // Eine aussortierte Nachricht, die ein Mitarbeiter ausdrücklich erneut verarbeiten lässt, wird ebenfalls nicht bestätigt.
    const ignored = await prisma.mailMessage.findFirstOrThrow({ where: { graphId: autoReply.id } });
    const reprocessed = await reprocessMailMessage(f.adminCtx, ignored.id, new Date(Date.now() + 2 * 3_600_000));
    expect(reprocessed.outcome).toBe("ticket");
    expect(await acknowledgements()).toHaveLength(1);
  });

  it("sendet höchstens eine Bestätigung je Adresse und Stunde und vermerkt das im Ticket", async () => {
    await enable();
    const start = new Date(Date.now() + 60_000);
    fake.deliver({ from: "anna@alpha.example", subject: "Erstes Anliegen", html: "<p>1</p>" });
    const second = fake.deliver({ from: "Anna@Alpha.example", subject: "Zweites Anliegen", html: "<p>2</p>" });
    fake.deliver({ from: "bert@alpha.example", subject: "Anderer Absender", html: "<p>3</p>" });
    expect(await sync(start)).toMatchObject({ tickets: 3 });
    expect((await acknowledgements()).map((m) => (m.toRecipients as { address: string }[])[0]!.address)).toEqual(["anna@alpha.example", "bert@alpha.example"]);

    const timeline = await getTimeline(f.adminCtx, await ticketOf(second.id));
    expect(timeline.comments.map((c) => [c.authorType, c.visibility])).toEqual([
      ["CONTACT", "PUBLIC"],
      ["SYSTEM", "INTERNAL"],
    ]);
    expect(timeline.comments[1]!.bodyHtml).toContain(`Keine Eingangsbestätigung gesendet: anna@alpha.example hat in den letzten ${ACKNOWLEDGEMENT_INTERVAL_MINUTES} Minuten bereits eine erhalten`);

    // Nach Ablauf des Zeitraums gibt es wieder eine.
    fake.deliver({ from: "anna@alpha.example", subject: "Drittes Anliegen", html: "<p>4</p>" });
    await sync(new Date(start.getTime() + (ACKNOWLEDGEMENT_INTERVAL_MINUTES + 1) * 60_000));
    expect(await acknowledgements()).toHaveLength(3);
  });

  it("bestätigt ein Folgeticket zu einem geschlossenen Ticket nur, wenn der Absender Ansprechpartner des Kunden ist", async () => {
    await enable();
    const first = fake.deliver({ from: "anna@alpha.example", subject: "Druckproblem", html: "<p>1</p>" });
    await sync();
    const ticketId = await ticketOf(first.id);
    const ticket = await getTicket(f.adminCtx, ticketId);
    await updateTicket(f.agentCtx, ticketId, { status: "CLOSED" });
    expect(await acknowledgements()).toHaveLength(1);

    // Fremder Absender, der auf die alte E-Mail antwortet: Folgeticket ja, Bestätigung nein.
    const later = new Date(Date.now() + 2 * 3_600_000);
    fake.deliver({ from: "extern@dienstleister.example", subject: "AW: Druckproblem", inReplyTo: first.internetMessageId!, html: "<p>Von außen</p>" });
    expect(await sync(later)).toMatchObject({ tickets: 1 });
    expect(await acknowledgements()).toHaveLength(1);

    // Der Ansprechpartner selbst: Folgeticket mit Bestätigung (die Begrenzung je Adresse ist abgelaufen).
    fake.deliver({ from: "anna@alpha.example", subject: `AW: Druckproblem [SD-${ticket.number}]`, inReplyTo: first.internetMessageId!, html: "<p>Das Problem ist zurück.</p>" });
    expect(await sync(new Date(later.getTime() + 60_000))).toMatchObject({ tickets: 1 });
    const acks = await acknowledgements();
    expect(acks).toHaveLength(2);
    expect(acks[1]!.ticketId).not.toBe(ticketId);
    expect(acks[1]!.toRecipients).toEqual([{ address: "anna@alpha.example", name: "Anna Albrecht" }]);
  });

  it("richtet sich nach dem aktuellen Schalter; Ausschalten behält den Text", async () => {
    await enable();
    await updateMailSettings(f.adminCtx, { acknowledgementEnabled: false });
    fake.deliver({ from: "anna@alpha.example", subject: "Ohne Bestätigung", html: "<p>1</p>" });
    await sync();
    expect(await acknowledgements()).toHaveLength(0);
    // Der Text bleibt beim Ausschalten erhalten.
    expect((await getMailSettings(f.adminCtx)).acknowledgement).toMatchObject({ enabled: false, bodyHtml: DEFAULT_ACKNOWLEDGEMENT_HTML });
  });

  it("schlägt der Versand fehl, steht die Bestätigung im Ausgang; niemand wird ohne Bezug benachrichtigt", async () => {
    await enable();
    fake.failNext({ method: "POST", path: /\/send$/, status: 400, code: "ErrorInvalidRecipients" });
    const inbound = fake.deliver({ from: "anna@alpha.example", subject: "Adresse ungültig", html: "<p>x</p>" });
    await sync();
    await sendQueuedMail();
    const [ack] = await acknowledgements();
    expect(ack).toMatchObject({ status: "FAILED" });
    expect((await listOutboundMessages(f.adminCtx, { status: "FAILED", limit: 10 })).items.map((i) => [i.id, i.acknowledgement])).toEqual([[ack!.id, true]]);
    // Ohne Verfasser und ohne Bearbeiter gibt es niemanden, dem der Fehlschlag persönlich zuzuordnen wäre.
    for (const user of [f.admin, f.agent]) expect((await notificationsOf(user.id)).map((n) => n.type)).not.toContain("MAIL_DELIVERY_FAILED");
    expect((await getTicket(f.adminCtx, await ticketOf(inbound.id))).status).toBe("NEW");
  });
});

describe("Einstellungen der Eingangsbestätigung", () => {
  it("prüft und bereinigt den Text", async () => {
    // Einschalten ohne Text ist nicht möglich.
    await expect(updateMailSettings(f.adminCtx, { acknowledgementEnabled: true })).rejects.toBeInstanceOf(ValidationError);
    await expect(updateMailSettings(f.adminCtx, { acknowledgementEnabled: true, acknowledgementHtml: "<p> </p>" })).rejects.toBeInstanceOf(ValidationError);
    // Unbekannte Platzhalter stünden wörtlich in der E-Mail.
    await expect(updateMailSettings(f.adminCtx, { acknowledgementHtml: "<p>Hallo {{agent.name}}</p>" })).rejects.toThrow(/Unbekannter Platzhalter \{\{agent\.name\}\}/);

    const saved = await updateMailSettings(f.adminCtx, { acknowledgementHtml: '<p onclick="x()">Danke! Nummer {{ ticket.number }}<script>alert(1)</script></p>' });
    expect(saved.acknowledgement.bodyHtml).toBe("<p>Danke! Nummer {{ ticket.number }}</p>");
    expect(saved.acknowledgement.enabled).toBe(false);
    const enabled = await updateMailSettings(f.adminCtx, { acknowledgementEnabled: true });
    expect(enabled.acknowledgement.enabled).toBe(true);
    // Den Text zu leeren, während die Bestätigung eingeschaltet ist, geht nicht.
    await expect(updateMailSettings(f.adminCtx, { acknowledgementHtml: null })).rejects.toBeInstanceOf(ValidationError);

    const audit = await prisma.auditLog.findMany({ where: { action: "mail.settings_update" }, orderBy: { at: "asc" } });
    expect(audit.map((a) => a.metadata)).toEqual([{ acknowledgementTextChanged: true }, { acknowledgementEnabled: true }]);
  });
});
