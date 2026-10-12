import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { createCommentSchema, createTicketSchema } from "@/modules/tickets/schemas";
import {
  addComment,
  bulkUpdateTickets,
  createTicket,
  getTicket,
  getTimeline,
  linkTickets,
  listTickets,
  mergeTickets,
  unlinkTickets,
  updateTicket,
} from "@/modules/tickets/service";
import { createView, deleteView, listViews, SYSTEM_VIEWS, updateView } from "@/modules/tickets/views";
import { html, seedFixtures, type Fixtures } from "./helpers";

// Montag, 14.10.2030 (bewusst in der Zukunft, damit SLA-Zustände nicht von der Systemzeit abhängen), 09:00 Uhr Europe/Berlin (MESZ = UTC+2)
const MON_0900 = new Date("2030-10-14T07:00:00Z");
const at = (iso: string) => new Date(iso);

let f: Fixtures;

function ticketInput(overrides: Partial<Parameters<typeof createTicketSchema.parse>[0] & object> = {}) {
  return createTicketSchema.parse({
    subject: "Service Layer liefert 401 nach Kennwortwechsel",
    descriptionHtml: html("Seit heute Morgen schlägt die Anmeldung am Service Layer fehl."),
    organizationId: f.orgA.id,
    contactId: f.contactA.id,
    ...overrides,
  });
}
const comment = (kind: "PUBLIC_REPLY" | "INTERNAL_NOTE" | "CUSTOMER_MESSAGE", text: string, extra: object = {}) =>
  createCommentSchema.parse({ kind, bodyHtml: html(text), ...extra });

beforeEach(async () => {
  f = await seedFixtures();
});

describe("Ticket anlegen", () => {
  it("vergibt fortlaufende Nummern ab 1000, legt die erste Nachricht an und berechnet SLA-Fristen", async () => {
    const created = await createTicket(f.agentCtx, ticketInput(), MON_0900);
    const second = await createTicket(f.agentCtx, ticketInput({ subject: "Zweites Ticket" }), MON_0900);
    expect(created.number).toBe(1000);
    expect(second.number).toBe(1001);

    const t = await getTicket(f.agentCtx, String(created.number));
    expect(t.status).toBe("NEW");
    expect(t.contract?.id).toBe(f.contractA.id); // Standardvertrag des Kunden
    expect(t.slaPolicy?.id).toBe(f.sla.id);
    // NORMAL: Reaktion 4 h → Mo 13:00; Lösung 24 Geschäftsstunden → Mi 15:00 (Ortszeit)
    expect(t.firstResponseDueAt?.toISOString()).toBe("2030-10-14T11:00:00.000Z");
    expect(t.resolutionDueAt?.toISOString()).toBe("2030-10-16T13:00:00.000Z");

    const timeline = await getTimeline(f.agentCtx, created.id);
    expect(timeline.comments).toHaveLength(1);
    expect(timeline.comments[0]).toMatchObject({ visibility: "PUBLIC", authorType: "CONTACT", authorName: "Anna Albrecht" });
    expect(timeline.events.map((e) => e.action)).toContain("ticket.create");

    const outbox = await prisma.outboxEvent.findMany({ where: { aggregateId: created.id } });
    expect(outbox.map((o) => o.type)).toEqual(["ticket.created"]);
  });

  it("setzt bei direkter Zuweisung den Status auf Offen und erzeugt ein Zuweisungsereignis", async () => {
    const created = await createTicket(f.agentCtx, ticketInput({ assigneeId: f.admin.id, tags: ["Service-Layer", "sap"] }), MON_0900);
    const t = await getTicket(f.agentCtx, created.id);
    expect(t.status).toBe("OPEN");
    expect(t.tags).toEqual(["sap", "service-layer"]);
    const events = await prisma.outboxEvent.findMany({ where: { aggregateId: created.id }, orderBy: { createdAt: "asc" } });
    expect(events.map((e) => e.type)).toContain("ticket.assigned");
  });

  it("lehnt Ansprechpartner und Verträge anderer Kunden ab", async () => {
    await expect(createTicket(f.agentCtx, ticketInput({ contactId: f.contactB.id }))).rejects.toBeInstanceOf(ValidationError);
    await expect(createTicket(f.agentCtx, ticketInput({ organizationId: f.orgB.id, contactId: null, contractId: f.contractA.id }))).rejects.toBeInstanceOf(ValidationError);
  });

  it("verhindert kundenübergreifende Verweise auch auf Datenbankebene", async () => {
    // Direkter Schreibzugriff an der Service-Schicht vorbei: der zusammengesetzte Fremdschlüssel greift.
    await expect(
      prisma.ticket.create({ data: { subject: "x", description: "x", organizationId: f.orgB.id, contactId: f.contactA.id } }),
    ).rejects.toThrow();
    await expect(
      prisma.ticket.create({ data: { subject: "x", description: "x", organizationId: f.orgB.id, contractId: f.contractA.id } }),
    ).rejects.toThrow();
  });

  it("entfernt gefährliches HTML aus der Beschreibung", async () => {
    const created = await createTicket(
      f.agentCtx,
      ticketInput({ descriptionHtml: '<p>Hallo <img src=x onerror="alert(1)"><script>alert(1)</script><a href="javascript:alert(1)">Link</a></p>' }),
    );
    const { comments } = await getTimeline(f.agentCtx, created.id);
    expect(comments[0]!.bodyHtml).not.toMatch(/script|onerror|javascript:/i);
    expect(comments[0]!.bodyHtml).toContain("Hallo");
  });
});

describe("Ticket ändern", () => {
  it("protokolliert Änderungen mit lesbaren Werten und öffnet neue Tickets bei Zuweisung", async () => {
    const { id } = await createTicket(f.agentCtx, ticketInput(), MON_0900);
    const result = await updateTicket(f.agentCtx, id, { assigneeId: f.agent.id, priority: "HIGH", categoryId: f.category.id, tags: ["edi"] });
    expect(result.changed.sort()).toEqual(["assigneeId", "categoryId", "priority", "status", "tags"]);
    const t = await getTicket(f.agentCtx, id);
    expect(t.status).toBe("OPEN");
    // HIGH: Lösung 8 Geschäftsstunden ab Erstellung → Mo 17:00 Ortszeit
    expect(t.resolutionDueAt?.toISOString()).toBe("2030-10-14T15:00:00.000Z");

    const { events } = await getTimeline(f.agentCtx, id);
    const update = events.find((e) => e.action === "ticket.update")!;
    expect(update.changes).toMatchObject({
      assigneeId: { from: null, to: "Ben Agent" },
      priority: { from: "NORMAL", to: "HIGH" },
      categoryId: { from: null, to: "SAP Business One" },
      status: { from: "NEW", to: "OPEN" },
    });
  });

  it("pausiert die Lösungs-SLA bei „Wartet auf Kunde“ und verlängert die Frist um die Pausenzeit", async () => {
    const { id } = await createTicket(f.agentCtx, ticketInput(), MON_0900);
    await updateTicket(f.agentCtx, id, { status: "PENDING" }, at("2030-10-14T08:00:00Z")); // Mo 10:00
    const paused = await getTicket(f.agentCtx, id);
    expect(paused.slaPausedAt).not.toBeNull();
    expect(paused.sla.state).toBe("paused");

    await updateTicket(f.agentCtx, id, { status: "OPEN" }, at("2030-10-14T10:00:00Z")); // Mo 12:00 → 120 min Pause
    const resumed = await getTicket(f.agentCtx, id);
    expect(resumed.slaPausedAt).toBeNull();
    expect(resumed.resolutionDueAt?.toISOString()).toBe("2030-10-16T15:00:00.000Z"); // Mi 17:00 statt 15:00
  });

  it("weist beim Lösen eines nicht zugewiesenen Tickets den handelnden Benutzer zu", async () => {
    const { id } = await createTicket(f.agentCtx, ticketInput());
    await updateTicket(f.agentCtx, id, { status: "SOLVED", followUpAt: undefined });
    const t = await getTicket(f.agentCtx, id);
    expect(t.assignee?.id).toBe(f.agent.id);
    expect(t.solvedAt).not.toBeNull();
  });

  it("sperrt geschlossene Tickets und verbietet die Rückkehr zu „Neu“", async () => {
    const { id } = await createTicket(f.agentCtx, ticketInput());
    await updateTicket(f.agentCtx, id, { status: "OPEN" });
    await expect(updateTicket(f.agentCtx, id, { status: "NEW" })).rejects.toBeInstanceOf(ValidationError);
    await updateTicket(f.agentCtx, id, { status: "CLOSED" });
    await expect(updateTicket(f.agentCtx, id, { priority: "LOW" })).rejects.toBeInstanceOf(ConflictError);
    await expect(addComment(f.agentCtx, id, comment("PUBLIC_REPLY", "Nachtrag"))).rejects.toBeInstanceOf(ConflictError);
    // Interne Notizen bleiben möglich.
    await expect(addComment(f.agentCtx, id, comment("INTERNAL_NOTE", "Nachtrag intern"))).resolves.toMatchObject({ visibility: "INTERNAL" });
  });

  it("löscht die Wiedervorlage beim Lösen", async () => {
    const { id } = await createTicket(f.agentCtx, ticketInput());
    await updateTicket(f.agentCtx, id, { followUpAt: "2026-11-01T08:00:00+01:00", followUpNote: "Rückruf" });
    expect((await getTicket(f.agentCtx, id)).followUpAt).not.toBeNull();
    await updateTicket(f.agentCtx, id, { status: "SOLVED" });
    expect((await getTicket(f.agentCtx, id)).followUpAt).toBeNull();
  });
});

describe("Nachrichten", () => {
  it("öffentliche Antwort: erfasst Erstreaktion, übernimmt das Ticket und öffnet es", async () => {
    const { id } = await createTicket(f.agentCtx, ticketInput(), MON_0900);
    await addComment(f.agentCtx, id, comment("PUBLIC_REPLY", "Wir prüfen das."), at("2030-10-14T07:30:00Z"));
    const t = await getTicket(f.agentCtx, id);
    expect(t.status).toBe("OPEN");
    expect(t.assignee?.id).toBe(f.agent.id);
    expect(t.firstRespondedAt?.toISOString()).toBe("2030-10-14T07:30:00.000Z");
    expect(t.lastAgentReplyAt).not.toBeNull();
  });

  it("„Senden als“: setzt den Status zusammen mit der Antwort", async () => {
    const { id } = await createTicket(f.agentCtx, ticketInput());
    await addComment(f.agentCtx, id, comment("PUBLIC_REPLY", "Bitte senden Sie uns das Log.", { setStatus: "PENDING" }));
    expect((await getTicket(f.agentCtx, id)).status).toBe("PENDING");
  });

  it("interne Notiz: bleibt intern, ändert weder Status noch Erstreaktion", async () => {
    const { id } = await createTicket(f.agentCtx, ticketInput());
    const note = await addComment(f.agentCtx, id, comment("INTERNAL_NOTE", "Kennwort in B1if nicht aktualisiert?"));
    expect(note.visibility).toBe("INTERNAL");
    const t = await getTicket(f.agentCtx, id);
    expect(t.status).toBe("NEW");
    expect(t.firstRespondedAt).toBeNull();
    const event = await prisma.outboxEvent.findFirst({ where: { type: "comment.created", aggregateId: id }, orderBy: { createdAt: "desc" } });
    expect(event?.payload).toMatchObject({ visibility: "INTERNAL", authorType: "AGENT" });
  });

  it("Kundennachricht: öffnet wartende Tickets wieder", async () => {
    const { id } = await createTicket(f.agentCtx, ticketInput());
    await addComment(f.agentCtx, id, comment("PUBLIC_REPLY", "Erledigt?", { setStatus: "SOLVED" }));
    await addComment(f.agentCtx, id, comment("CUSTOMER_MESSAGE", "Leider tritt der Fehler wieder auf."));
    const t = await getTicket(f.agentCtx, id);
    expect(t.status).toBe("OPEN");
    expect(t.solvedAt).toBeNull();
    expect(t.lastCustomerMessageAt).not.toBeNull();
  });

  it("die Sichtbarkeit einer Nachricht lässt sich auch per Direktzugriff nicht ändern (Trigger)", async () => {
    const { id } = await createTicket(f.agentCtx, ticketInput());
    const note = await addComment(f.agentCtx, id, comment("INTERNAL_NOTE", "Nur intern."));
    await expect(prisma.comment.update({ where: { id: note.id }, data: { visibility: "PUBLIC" } })).rejects.toThrow(/Sichtbarkeit/);
    // Nachrichten von Kontakten können nie intern sein (CHECK-Constraint).
    await expect(
      prisma.comment.create({ data: { ticketId: id, organizationId: f.orgA.id, visibility: "INTERNAL", authorType: "CONTACT", authorContactId: f.contactA.id, bodyHtml: "x", bodyText: "x" } }),
    ).rejects.toThrow();
  });

  it("lehnt leere Nachrichten ab", async () => {
    const { id } = await createTicket(f.agentCtx, ticketInput());
    await expect(addComment(f.agentCtx, id, comment("PUBLIC_REPLY", "   "))).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("Zusammenführen und Verknüpfen", () => {
  it("verschiebt Nachrichten in das Zielticket und schließt das Quellticket", async () => {
    const source = await createTicket(f.agentCtx, ticketInput({ subject: "Dublette zum 401-Fehler", tags: ["dublette"] }));
    const target = await createTicket(f.agentCtx, ticketInput());
    await addComment(f.agentCtx, source.id, comment("INTERNAL_NOTE", "Notiz am Quellticket"));

    await mergeTickets(f.agentCtx, source.id, target.id);

    const s = await getTicket(f.agentCtx, source.id);
    expect(s.status).toBe("CLOSED");
    expect(s.mergedInto?.id).toBe(target.id);
    const t = await getTicket(f.agentCtx, target.id);
    expect(t.mergedFrom.map((m) => m.id)).toEqual([source.id]);
    expect(t.tags).toContain("dublette");

    const targetTimeline = await getTimeline(f.agentCtx, target.id);
    // 2 Anfragen + Notiz + Systemhinweis
    expect(targetTimeline.comments).toHaveLength(4);
    expect(targetTimeline.comments.filter((c) => c.authorType === "SYSTEM")).toHaveLength(1);
    const sourceTimeline = await getTimeline(f.agentCtx, source.id);
    expect(sourceTimeline.comments).toHaveLength(1);
    expect(sourceTimeline.comments[0]!.bodyHtml).toContain(`#${target.number}`);

    // Zusammengeführte Tickets erscheinen standardmäßig nicht in Listen.
    const list = await listTickets(f.agentCtx, { filter: {} });
    expect(list.items.map((i) => i.id)).toEqual([target.id]);
    await expect(mergeTickets(f.agentCtx, source.id, target.id)).rejects.toBeInstanceOf(ConflictError);
  });

  it("verweigert das Zusammenführen über Kundengrenzen hinweg", async () => {
    const a = await createTicket(f.agentCtx, ticketInput());
    const b = await createTicket(f.agentCtx, ticketInput({ organizationId: f.orgB.id, contactId: f.contactB.id }));
    await expect(mergeTickets(f.agentCtx, a.id, b.id)).rejects.toBeInstanceOf(ValidationError);
  });

  it("verknüpft Tickets in beide Richtungen sichtbar und entfernt die Verknüpfung wieder", async () => {
    const a = await createTicket(f.agentCtx, ticketInput());
    const b = await createTicket(f.agentCtx, ticketInput({ subject: "Folgefehler im B1if-Szenario" }));
    const link = await linkTickets(f.agentCtx, a.id, b.id, "CAUSED_BY");
    await expect(linkTickets(f.agentCtx, a.id, b.id, "CAUSED_BY")).rejects.toBeInstanceOf(ConflictError);
    expect((await getTicket(f.agentCtx, a.id)).links).toMatchObject([{ type: "CAUSED_BY", direction: "out", ticket: { id: b.id } }]);
    expect((await getTicket(f.agentCtx, b.id)).links).toMatchObject([{ type: "CAUSED_BY", direction: "in", ticket: { id: a.id } }]);
    await unlinkTickets(f.agentCtx, b.id, link.id);
    expect((await getTicket(f.agentCtx, a.id)).links).toHaveLength(0);
  });

  it("legt Folgetickets zu geschlossenen Tickets mit Verknüpfung an", async () => {
    const origin = await createTicket(f.agentCtx, ticketInput());
    await updateTicket(f.agentCtx, origin.id, { status: "CLOSED" });
    const follow = await createTicket(f.agentCtx, ticketInput({ subject: "Folgeticket", followUpOfTicketId: origin.id }));
    expect((await getTicket(f.agentCtx, follow.id)).links).toMatchObject([{ type: "FOLLOW_UP_OF", direction: "out", ticket: { id: origin.id } }]);
  });
});

describe("Listen, Filter, Suche, Massenaktionen", () => {
  it("filtert nach Status, Bearbeiter, Tags und SLA-Zustand", async () => {
    const overdue = await createTicket(f.agentCtx, ticketInput({ subject: "Überfällig", priority: "URGENT" }), new Date(Date.now() - 3 * 86_400_000));
    const mine = await createTicket(f.agentCtx, ticketInput({ subject: "Meins", assigneeId: f.agent.id, tags: ["edi"] }));
    const solved = await createTicket(f.agentCtx, ticketInput({ subject: "Gelöst" }));
    await updateTicket(f.agentCtx, solved.id, { status: "SOLVED" });

    const ids = async (filter: Parameters<typeof listTickets>[1]["filter"]) => (await listTickets(f.agentCtx, { filter })).items.map((i) => i.id).sort();
    expect(await ids({ assignee: ["none"] })).toEqual([overdue.id]);
    expect(await ids({ assignee: ["me"], status: ["OPEN"] })).toEqual([mine.id]);
    expect(await ids({ tags: ["edi"] })).toEqual([mine.id]);
    expect(await ids({ status: ["SOLVED"] })).toEqual([solved.id]);
    expect(await ids({ sla: "breached" })).toEqual([overdue.id]);

    const list = await listTickets(f.agentCtx, { filter: {}, sort: "priority", dir: "desc" });
    expect(list.items[0]!.id).toBe(overdue.id);
    expect(list.items[0]!.sla.state).toBe("breached");
  });

  it("findet Tickets über Betreff, Nummer und Inhalte von Nachrichten (Volltext)", async () => {
    const a = await createTicket(f.agentCtx, ticketInput());
    const b = await createTicket(f.agentCtx, ticketInput({ subject: "EDI: DESADV wird abgelehnt", descriptionHtml: html("Der Partner meldet einen Syntaxfehler im UNH-Segment.") }));
    await addComment(f.agentCtx, a.id, comment("INTERNAL_NOTE", "Ursache war ein Deadlock im B1if-Szenario."));

    const search = async (q: string) => (await listTickets(f.agentCtx, { filter: { q } })).items.map((i) => i.id);
    expect(await search("desadv")).toEqual([b.id]);
    expect(await search("UNH-Segment")).toEqual([b.id]);
    expect(await search("deadl")).toEqual([a.id]); // Präfixsuche in interner Notiz
    expect(await search(`#${b.number}`)).toEqual([b.id]);
    expect(await search("gibtesnicht")).toEqual([]);
  });

  it("Massenaktion überspringt geschlossene Tickets und meldet den Grund", async () => {
    const open = await createTicket(f.agentCtx, ticketInput());
    const closed = await createTicket(f.agentCtx, ticketInput({ subject: "Geschlossen" }));
    await updateTicket(f.agentCtx, closed.id, { status: "CLOSED" });

    const result = await bulkUpdateTickets(f.agentCtx, { ticketIds: [open.id, closed.id], changes: { assigneeId: f.admin.id, addTags: ["sammel"] } });
    expect(result.updated).toBe(1);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]!.reason).toMatch(/geschlossen/);
    const t = await getTicket(f.agentCtx, open.id);
    expect(t.assignee?.id).toBe(f.admin.id);
    expect(t.tags).toEqual(["sammel"]);
  });
});

describe("Gespeicherte Ansichten", () => {
  beforeEach(async () => {
    await prisma.ticketView.createMany({
      data: SYSTEM_VIEWS.map((v, i) => ({ systemKey: v.systemKey, name: v.name, filter: v.filter, sortField: v.sortField, sortDir: v.sortDir, position: i })),
    });
  });

  it("liefert Standardansichten mit Zählern aus Sicht des Benutzers", async () => {
    await createTicket(f.agentCtx, ticketInput({ assigneeId: f.agent.id }));
    await createTicket(f.agentCtx, ticketInput({ subject: "Unzugewiesen" }));
    const views = await listViews(f.agentCtx);
    const count = (key: string) => views.find((v) => v.systemKey === key)?.count;
    expect(count("my_unsolved")).toBe(1);
    expect(count("unassigned")).toBe(1);
    expect(count("all_unsolved")).toBe(2);
    expect((await listViews(f.adminCtx)).find((v) => v.systemKey === "my_unsolved")?.count).toBe(0);
  });

  it("persönliche Ansichten sind privat; gemeinsame Ansichten erfordern die Berechtigung", async () => {
    const personal = await createView(f.agentCtx, { name: "EDI-Tickets", filter: { tags: ["edi"] } });
    expect((await listViews(f.agentCtx)).some((v) => v.id === personal.id)).toBe(true);
    expect((await listViews(f.adminCtx)).some((v) => v.id === personal.id)).toBe(false);
    await expect(createView(f.agentCtx, { name: "Team", filter: {}, shared: true })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(deleteView(f.adminCtx, personal.id)).rejects.toBeInstanceOf(NotFoundError);

    await updateView(f.agentCtx, personal.id, { name: "EDI" });
    const updated = (await listViews(f.agentCtx)).find((v) => v.id === personal.id)!;
    expect(updated.name).toBe("EDI");
    expect(updated.shared).toBe(false); // Teiländerung setzt keine Standardwerte
    expect(updated.filter).toEqual({ tags: ["edi"] });

    const system = (await listViews(f.agentCtx)).find((v) => v.isSystem)!;
    await expect(deleteView(f.adminCtx, system.id)).rejects.toBeInstanceOf(ForbiddenError);
  });
});
