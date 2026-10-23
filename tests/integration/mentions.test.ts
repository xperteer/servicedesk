import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { listNotifications } from "@/modules/notifications/service";
import { createCommentSchema, createTicketSchema } from "@/modules/tickets/schemas";
import { addComment, createTicket, getTimeline } from "@/modules/tickets/service";
import { GET as mentionableRoute } from "@/app/api/v1/tickets/[id]/mentionable/route";
import { callRoute } from "./api-helpers";
import { html, seedFixtures, type Fixtures } from "./helpers";

let f: Fixtures;
beforeEach(async () => {
  f = await seedFixtures();
});

const mention = (user: { id: string; name: string }) => `<span data-type="mention" data-id="${user.id}" data-label="${user.name}">@${user.name}</span>`;
const ticketFor = (orgId: string) => createTicket(f.adminCtx, createTicketSchema.parse({ subject: "Schnittstelle hängt", descriptionHtml: html("Seit heute"), organizationId: orgId }));

describe("@Erwähnungen", () => {
  it("benachrichtigt erwähnte Mitarbeiter mit Zugriff – nicht ohne Zugriff, nicht sich selbst", async () => {
    const ticket = await ticketFor(f.orgB.id);
    const note = await addComment(f.agentCtx, ticket.id, createCommentSchema.parse({ kind: "INTERNAL_NOTE", bodyHtml: `<p>${mention(f.admin)} und ${mention(f.restricted)} und ${mention(f.agent)}: bitte prüfen</p>` }));

    const mentions = await prisma.notification.findMany({ where: { type: "MENTION" } });
    expect(mentions.map((n) => n.userId)).toEqual([f.admin.id]);
    expect(mentions[0]).toMatchObject({ title: "Ben Agent hat Sie in einer Notiz erwähnt", ticketId: ticket.id, body: "@Ada Admin und @Rita Restricted und @Ben Agent: bitte prüfen" });
    expect((await listNotifications(f.adminCtx)).items[0]).toMatchObject({ type: "MENTION", ticketNumber: ticket.number });
    // Die Erwähnungen bleiben als Chips im Verlauf erhalten (auch die ohne Benachrichtigung).
    const stored = (await getTimeline(f.adminCtx, ticket.id)).comments.find((c) => c.id === note.id)!;
    expect(stored.bodyHtml).toContain(`<span data-type="mention" data-id="${f.admin.id}" data-label="Ada Admin">@Ada Admin</span>`);
    expect((await prisma.auditLog.findFirstOrThrow({ where: { action: "comment.create", entityId: note.id } })).metadata).toMatchObject({ mentioned: 1 });
  });

  it("öffentliche Antworten und Weiterleitungen kennen keine Erwähnungen: nur Text, keine Benachrichtigung", async () => {
    const ticket = await ticketFor(f.orgA.id);
    const reply = await addComment(f.agentCtx, ticket.id, createCommentSchema.parse({ kind: "PUBLIC_REPLY", bodyHtml: `<p>Hallo ${mention(f.admin)}</p>` }));
    const customer = await addComment(f.agentCtx, ticket.id, createCommentSchema.parse({ kind: "CUSTOMER_MESSAGE", contactId: f.contactA.id, bodyHtml: `<p>${mention(f.admin)}</p>` }));
    const comments = await prisma.comment.findMany({ where: { id: { in: [reply.id, customer.id] } } });
    for (const c of comments) {
      expect(c.bodyHtml).not.toContain("data-id");
      expect(c.bodyHtml).toContain("@Ada Admin");
    }
    expect(await prisma.notification.count({ where: { type: "MENTION" } })).toBe(0);
  });

  it("Auswahlliste: nur aktive Mitarbeiter mit Zugriff auf den Kunden; fremde Tickets wie nicht vorhanden", async () => {
    const a = await ticketFor(f.orgA.id);
    const b = await ticketFor(f.orgB.id);
    await prisma.user.create({ data: { email: "weg@test.local", name: "Wolf Weg", role: "AGENT", isActive: false } });
    const listA = await callRoute(mentionableRoute, f.agent, { params: { id: String(a.number) } });
    expect(listA.json.map((u: { name: string }) => u.name)).toEqual(["Ada Admin", "Ben Agent", "Rita Restricted"]);
    expect(listA.json.find((u: { id: string; me: boolean }) => u.me).id).toBe(f.agent.id);
    const listB = await callRoute(mentionableRoute, f.agent, { params: { id: b.id } });
    expect(listB.json.map((u: { name: string }) => u.name)).toEqual(["Ada Admin", "Ben Agent"]);
    expect((await callRoute(mentionableRoute, f.restricted, { params: { id: b.id } })).status).toBe(404);
  });
});
