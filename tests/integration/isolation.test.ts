import { beforeEach, describe, expect, it } from "vitest";
import { NotFoundError } from "@/lib/errors";
import { getAttachmentFile, uploadAttachment } from "@/modules/attachments/service";
import { getOrganization, listContactsForOrganization, listOrganizations, updateContact } from "@/modules/organizations/service";
import { globalSearch } from "@/modules/search/service";
import { createCommentSchema, createTicketSchema } from "@/modules/tickets/schemas";
import { addComment, bulkUpdateTickets, createTicket, getTicket, getTimeline, linkTickets, listTickets, mergeTickets, updateTicket } from "@/modules/tickets/service";
import { createTimeEntry, listTimeEntries, startTimer } from "@/modules/time/service";
import { html, seedFixtures, type Fixtures } from "./helpers";

/**
 * Kundentrennung: Ein auf Kunde A eingeschränkter Benutzer darf Daten von Kunde B
 * weder lesen noch ändern – und nicht einmal deren Existenz erkennen (404 statt 403).
 */
let f: Fixtures;
let ticketA: { id: string; number: number };
let ticketB: { id: string; number: number };

beforeEach(async () => {
  f = await seedFixtures();
  ticketA = await createTicket(f.adminCtx, createTicketSchema.parse({ subject: "Alpha: Druckproblem Lieferschein", descriptionHtml: html("Layout verschoben"), organizationId: f.orgA.id }));
  ticketB = await createTicket(
    f.adminCtx,
    createTicketSchema.parse({ subject: "Beta: Geheimprojekt Zollschnittstelle", descriptionHtml: html("Vertrauliche Details zur Zollanbindung Neptun"), organizationId: f.orgB.id, contactId: f.contactB.id }),
  );
});

describe("Kundentrennung für eingeschränkte Benutzer", () => {
  it("Listen und Zähler enthalten nur zugelassene Kunden", async () => {
    const list = await listTickets(f.restrictedCtx, { filter: {} });
    expect(list.items.map((t) => t.id)).toEqual([ticketA.id]);
    expect(list.total).toBe(1);
    // Auch ein ausdrücklicher Filter auf den fremden Kunden liefert nichts.
    expect((await listTickets(f.restrictedCtx, { filter: { organizationId: [f.orgB.id] } })).total).toBe(0);
    expect((await listOrganizations(f.restrictedCtx)).map((o) => o.id)).toEqual([f.orgA.id]);
  });

  it("Einzelzugriffe auf fremde Tickets verhalten sich wie „nicht vorhanden“", async () => {
    for (const ref of [ticketB.id, String(ticketB.number)]) {
      await expect(getTicket(f.restrictedCtx, ref)).rejects.toBeInstanceOf(NotFoundError);
      await expect(getTimeline(f.restrictedCtx, ref)).rejects.toBeInstanceOf(NotFoundError);
      await expect(updateTicket(f.restrictedCtx, ref, { priority: "URGENT" })).rejects.toBeInstanceOf(NotFoundError);
      await expect(addComment(f.restrictedCtx, ref, createCommentSchema.parse({ kind: "INTERNAL_NOTE", bodyHtml: html("x") }))).rejects.toBeInstanceOf(NotFoundError);
    }
    await expect(getOrganization(f.restrictedCtx, f.orgB.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(listContactsForOrganization(f.restrictedCtx, f.orgB.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(updateContact(f.restrictedCtx, f.contactB.id, { lastName: "Gehackt" })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("Tickets können nicht für fremde Kunden angelegt, verknüpft oder zusammengeführt werden", async () => {
    await expect(
      createTicket(f.restrictedCtx, createTicketSchema.parse({ subject: "Fremd", descriptionHtml: html("x"), organizationId: f.orgB.id })),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(linkTickets(f.restrictedCtx, ticketA.id, ticketB.id, "RELATES_TO")).rejects.toBeInstanceOf(NotFoundError);
    await expect(mergeTickets(f.restrictedCtx, ticketA.id, ticketB.id)).rejects.toBeInstanceOf(NotFoundError);
    const bulk = await bulkUpdateTickets(f.restrictedCtx, { ticketIds: [ticketA.id, ticketB.id], changes: { priority: "HIGH" } });
    expect(bulk.updated).toBe(1);
    expect((await getTicket(f.adminCtx, ticketB.id)).priority).toBe("NORMAL");
  });

  it("Suche liefert keine Treffer aus fremden Kunden – weder Tickets noch Inhalte noch Kontakte", async () => {
    for (const q of ["Geheimprojekt", "Neptun", "Zollanbindung", String(ticketB.number), "Bauer", "Beta"]) {
      const result = await globalSearch(f.restrictedCtx, q);
      expect(result.tickets, q).toEqual([]);
      expect(result.organizations, q).toEqual([]);
      expect(result.contacts, q).toEqual([]);
      expect((await listTickets(f.restrictedCtx, { filter: { q } })).total, q).toBe(0);
    }
    // Gegenprobe: Administratoren finden die Inhalte.
    expect((await globalSearch(f.adminCtx, "Neptun")).tickets.map((t) => t.id)).toEqual([ticketB.id]);
    expect((await globalSearch(f.restrictedCtx, "Lieferschein")).tickets.map((t) => t.id)).toEqual([ticketA.id]);
  });

  it("Verknüpfungen zu fremden Tickets werden nicht ausgeliefert", async () => {
    await linkTickets(f.adminCtx, ticketA.id, ticketB.id, "RELATES_TO");
    expect((await getTicket(f.adminCtx, ticketA.id)).links).toHaveLength(1);
    expect((await getTicket(f.restrictedCtx, ticketA.id)).links).toEqual([]);
  });

  it("Zeiten und Anhänge fremder Kunden sind unzugänglich", async () => {
    await createTimeEntry(f.adminCtx, { ticketId: ticketB.id, serviceTypeId: f.support.id, workDate: "2026-10-12", durationMinutes: 30, description: "Analyse Zollschnittstelle" });
    const upload = await uploadAttachment(f.adminCtx, { ticketRef: ticketB.id, fileName: "geheim.txt", data: Buffer.from("streng vertraulich") });

    expect((await listTimeEntries(f.restrictedCtx, { filter: {} })).items).toEqual([]);
    expect((await listTimeEntries(f.restrictedCtx, { filter: { organizationId: [f.orgB.id] } })).total).toBe(0);
    await expect(createTimeEntry(f.restrictedCtx, { ticketId: ticketB.id, serviceTypeId: f.support.id, workDate: "2026-10-12", durationMinutes: 5, description: "fremd" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(startTimer(f.restrictedCtx, ticketB.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getAttachmentFile(f.restrictedCtx, upload.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(uploadAttachment(f.restrictedCtx, { ticketRef: ticketB.id, fileName: "x.txt", data: Buffer.from("x") })).rejects.toBeInstanceOf(NotFoundError);
  });
});
