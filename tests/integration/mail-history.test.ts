import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { syncMailbox } from "@/modules/mail/inbound";
import { setOutboundSleep } from "@/modules/mail/outbound";
import { addComment, getTicket } from "@/modules/tickets/service";
import type { FakeGraph } from "../support/fake-graph";
import { html, seedFixtures, type Fixtures } from "./helpers";
import { createMailbox, pointAppAtFakeGraph, publicReply, startFakeGraph, stopFakeGraph } from "./mail-helpers";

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
  fake.resetLog();
  await createMailbox(fake);
});

async function ticketFromMail() {
  const inbound = fake.deliver({ from: { address: "anna@alpha.example", name: "Anna Albrecht" }, subject: "Druckproblem Lieferschein", html: "<p>Das Layout ist verschoben.</p>" });
  expect((await syncMailbox()).state).toBe("ok");
  const row = await prisma.mailMessage.findFirstOrThrow({ where: { graphId: inbound.id } });
  return getTicket(f.adminCtx, row.ticketId!);
}

const lastOutboundBody = async () => (await prisma.mailMessage.findFirstOrThrow({ where: { direction: "OUTBOUND" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] })).bodyHtml;
const to = { to: ["anna@alpha.example"] };

describe("Bisheriger Verlauf in Antworten per E-Mail", () => {
  it("hängt den öffentlichen Verlauf als Zitat an – ohne interne Notizen, die neue Antwort oben", async () => {
    const ticket = await ticketFromMail();
    await addComment(f.agentCtx, ticket.id, { kind: "INTERNAL_NOTE", bodyHtml: html("Zugang Server: admin / GEHEIM-INTERN"), attachmentIds: [] });
    await addComment(f.agentCtx, ticket.id, publicReply("Erste Antwort: bitte Druckertreiber prüfen.", to));
    await addComment(f.agentCtx, ticket.id, publicReply("Zweite Antwort: Layout ist korrigiert.", to));

    const body = await lastOutboundBody();
    const history = body.indexOf("data-servicedesk-history");
    expect(history).toBeGreaterThan(body.indexOf("Zweite Antwort"));
    expect(body).toContain(`Bisheriger Verlauf zu Ticket SD-${ticket.number}`);
    expect(body.slice(history)).toContain("Erste Antwort: bitte Druckertreiber prüfen.");
    expect(body.slice(history)).toContain("Das Layout ist verschoben.");
    expect(body.slice(history)).toContain("Anna Albrecht");
    expect(body).not.toContain("GEHEIM-INTERN");
    // Die neue Antwort steht nicht noch einmal im Zitat.
    expect(body.slice(history)).not.toContain("Zweite Antwort");
    // Neueste zuerst.
    expect(body.indexOf("Erste Antwort", history)).toBeLessThan(body.indexOf("Das Layout ist verschoben.", history));
  });

  it(`zitiert höchstens 5 Nachrichten`, async () => {
    const ticket = await ticketFromMail();
    for (let i = 1; i <= 7; i++) await addComment(f.agentCtx, ticket.id, publicReply(`Nachricht Nummer ${i}.`, to));
    const body = await lastOutboundBody();
    const quoted = body.slice(body.indexOf("data-servicedesk-history"));
    expect(quoted.match(/<blockquote/g)).toHaveLength(5);
    expect(quoted).toContain("Nachricht Nummer 6.");
    expect(quoted).toContain("Nachricht Nummer 2.");
    expect(quoted).not.toContain("Nachricht Nummer 1.");
    expect(quoted).not.toContain("Nachricht Nummer 7.");
  });

  it("abgeschaltet: nur die neue Antwort", async () => {
    await prisma.mailbox.updateMany({ data: { quoteHistory: false } });
    const ticket = await ticketFromMail();
    await addComment(f.agentCtx, ticket.id, publicReply("Antwort ohne Verlauf.", to));
    const body = await lastOutboundBody();
    expect(body).toContain("Antwort ohne Verlauf.");
    expect(body).not.toContain("data-servicedesk-history");
    expect(body).not.toContain("Das Layout ist verschoben.");
  });

  it("englische Kunden erhalten die Überschrift auf Englisch", async () => {
    await prisma.contact.update({ where: { id: f.contactA.id }, data: { language: "EN" } });
    const ticket = await ticketFromMail();
    await addComment(f.agentCtx, ticket.id, publicReply("Reply.", to));
    expect(await lastOutboundBody()).toContain(`Previous messages in ticket SD-${ticket.number}`);
  });
});
