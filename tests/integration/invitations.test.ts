import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { ConflictError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { invitePortalContact, inviteUser } from "@/modules/invitations/service";
import { deleteOldLoginCodes, redeemEmailLogin } from "@/modules/portal/email-login";
import type { FakeGraph } from "../support/fake-graph";
import { seedFixtures, type Fixtures } from "./helpers";
import { createMailbox, disableMail, pointAppAtFakeGraph, startFakeGraph, stopFakeGraph } from "./mail-helpers";

let graph: FakeGraph;
let f: Fixtures;

beforeAll(async () => {
  graph = await startFakeGraph();
});
afterAll(async () => {
  await stopFakeGraph(graph);
});
beforeEach(async () => {
  pointAppAtFakeGraph(graph);
  f = await seedFixtures();
  await createMailbox(graph);
  graph.directMails.length = 0;
});

describe("Einladung an Mitarbeiter", () => {
  it("sendet Adresse und Hinweis auf Microsoft – nur mit user.manage; protokolliert", async () => {
    const { invitedAt } = await inviteUser(f.adminCtx, f.agent.id);
    expect(invitedAt).toBeInstanceOf(Date);
    const mail = graph.directMails.at(-1)!;
    expect(mail.to).toEqual(["agent@test.local"]);
    expect(mail.subject).toBe("Einladung zum xperteer ServiceDesk");
    expect(mail.bodyHtml).toContain("http://localhost:3000");
    expect(mail.bodyHtml).toContain("Mit Microsoft anmelden");
    expect(mail.bodyHtml).toContain("Ada Admin hat Sie");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: f.agent.id } })).invitedAt).not.toBeNull();
    expect(await prisma.auditLog.count({ where: { action: "user.invite" } })).toBe(1);

    await expect(inviteUser(f.agentCtx, f.admin.id)).rejects.toBeInstanceOf(ForbiddenError);
    await prisma.user.update({ where: { id: f.agent.id }, data: { isActive: false } });
    await expect(inviteUser(f.adminCtx, f.agent.id)).rejects.toThrow(/deaktiviert/);
  });

  it("ohne E-Mail-Anbindung: verständliche Meldung, nichts gesendet", async () => {
    disableMail();
    await expect(inviteUser(f.adminCtx, f.agent.id)).rejects.toThrow(/E-Mail-Anbindung/);
  });
});

describe("Einladung zum Kundenportal", () => {
  it("nur mit Portalzugang; Link meldet an (7 Tage, einmal); Sprache des Ansprechpartners", async () => {
    await expect(invitePortalContact(f.agentCtx, f.contactA.id)).rejects.toThrow(/Zugang zum Kundenportal/);
    await prisma.contact.update({ where: { id: f.contactA.id }, data: { portalAccess: true, language: "EN" } });

    await invitePortalContact(f.agentCtx, f.contactA.id);
    const mail = graph.directMails.at(-1)!;
    expect(mail.to).toEqual(["anna@alpha.example"]);
    expect(mail.subject).toBe("Your access to the xperteer Customer Portal");
    expect(mail.bodyHtml).toContain("Ben Agent from xperteer");
    const token = /token=([A-Za-z0-9_-]+)/.exec(mail.bodyHtml)![1]!;
    const row = await prisma.portalLoginCode.findFirstOrThrow();
    expect(row.expiresAt.getTime() - Date.now()).toBeGreaterThan(6.9 * 24 * 3600_000);
    expect((await prisma.contact.findUniqueOrThrow({ where: { id: f.contactA.id } })).portalInvitedAt).not.toBeNull();
    expect(await prisma.auditLog.count({ where: { action: "contact.portal_invite" } })).toBe(1);

    // Das Aufräumen lässt offene Einladungen stehen.
    await deleteOldLoginCodes(new Date(Date.now() + 2 * 24 * 3600_000));
    expect(await prisma.portalLoginCode.count()).toBe(1);

    expect((await redeemEmailLogin({ token })).id).toBe(f.contactA.id);
    await expect(redeemEmailLogin({ token })).rejects.toThrow(/ungültig/);
  });

  it("fremder Kunde: nicht vorhanden; ohne Adresse bzw. inaktiv: abgelehnt", async () => {
    await prisma.contact.update({ where: { id: f.contactB.id }, data: { portalAccess: true } });
    await expect(invitePortalContact(f.restrictedCtx, f.contactB.id)).rejects.toBeInstanceOf(NotFoundError);
    await prisma.contact.update({ where: { id: f.contactB.id }, data: { isActive: false } });
    await expect(invitePortalContact(f.adminCtx, f.contactB.id)).rejects.toBeInstanceOf(ConflictError);
    const noMail = await prisma.contact.create({ data: { organizationId: f.orgA.id, lastName: "Ohne", portalAccess: true } });
    await expect(invitePortalContact(f.adminCtx, noMail.id)).rejects.toThrow(/keine E-Mail-Adresse/);
    expect(graph.directMails).toHaveLength(0);
  });
});
