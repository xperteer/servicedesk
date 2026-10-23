import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { saveSlaPolicy } from "@/modules/catalog/service";
import { processSlaRecompute } from "@/modules/tickets/holiday-service";
import { createTicketSchema } from "@/modules/tickets/schemas";
import { createTicket, getTicket, updateTicket } from "@/modules/tickets/service";
import { GET as holidaysGet, PUT as holidaysPut } from "@/app/api/v1/admin/holidays/route";
import { POST as customPost } from "@/app/api/v1/admin/holidays/custom/route";
import { DELETE as customDelete } from "@/app/api/v1/admin/holidays/custom/[id]/route";
import { callRoute } from "./api-helpers";
import { html, seedFixtures, SLA_TARGETS, type Fixtures } from "./helpers";

let f: Fixtures;
beforeEach(async () => {
  f = await seedFixtures();
});

// Do 24.12.2026 16:00 MEZ
const CHRISTMAS_EVE = new Date("2026-12-24T15:00:00Z");
const newTicket = () =>
  createTicket(f.agentCtx, createTicketSchema.parse({ subject: "Druck hängt", descriptionHtml: html("Seit heute früh"), organizationId: f.orgB.id, priority: "NORMAL" }), CHRISTMAS_EVE);
const due = async (id: string) => {
  const t = await getTicket(f.adminCtx, id);
  return { firstResponse: t.firstResponseDueAt?.toISOString(), resolution: t.resolutionDueAt?.toISOString() };
};

describe("Feiertage in der SLA", () => {
  it("bundesweite Feiertage gelten ohne Einrichtung; Änderungen berechnen offene Tickets neu", async () => {
    const t = await newTicket();
    // 4 h Reaktion: 1 h am 24.12., Weihnachten und Wochenende übersprungen, 3 h am Mo 28.12. → 11:00 MEZ
    expect((await due(t.id)).firstResponse).toBe("2026-12-28T10:00:00.000Z");

    const added = await callRoute(customPost, f.admin, { method: "POST", body: { date: "2026-12-28", name: "Betriebsruhe", recurring: false } });
    expect(added.status).toBe(201);
    expect((await prisma.holidaySettings.findUniqueOrThrow({ where: { id: "default" } })).recomputeRequestedAt).not.toBeNull();
    expect(await processSlaRecompute()).toBe(1);
    expect((await due(t.id)).firstResponse).toBe("2026-12-29T10:00:00.000Z");
    expect(await processSlaRecompute()).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: "sla.recompute" } })).toBe(1);

    // Gesetzliche Feiertage aus: Fr 25.12. zählt wieder, der eigene Tag 28.12. bleibt frei.
    expect((await callRoute(holidaysPut, f.admin, { method: "PUT", body: { statutoryEnabled: false, state: null } })).status).toBe(204);
    await processSlaRecompute();
    expect((await due(t.id)).firstResponse).toBe("2026-12-25T10:00:00.000Z");

    const view = await callRoute(holidaysGet, f.admin, { url: "http://localhost:3000/api/v1/admin/holidays?year=2026" });
    expect(view.json.holidays).toEqual([{ date: "2026-12-28", name: "Betriebsruhe", source: "custom" }]);
    expect((await callRoute(customDelete, f.admin, { method: "DELETE", params: { id: added.json.id } })).status).toBe(204);
    await processSlaRecompute();
    expect((await due(t.id)).firstResponse).toBe("2026-12-25T10:00:00.000Z");
    expect(await prisma.auditLog.count({ where: { action: { in: ["holiday.create", "holiday.delete", "holiday.settings"] } } })).toBe(3);
  });

  it("Bundesland ergänzt Feiertage; nur Administratoren pflegen den Kalender", async () => {
    await callRoute(holidaysPut, f.admin, { method: "PUT", body: { statutoryEnabled: true, state: "NW" } });
    const view = await callRoute(holidaysGet, f.admin, { url: "http://localhost:3000/api/v1/admin/holidays?year=2026" });
    expect(view.json.holidays.map((h: { name: string }) => h.name)).toEqual(expect.arrayContaining(["Fronleichnam", "Allerheiligen"]));
    expect(view.json.state).toBe("NW");
    expect((await callRoute(holidaysGet, f.agent)).status).toBe(403);
    expect((await callRoute(holidaysPut, f.admin, { method: "PUT", body: { statutoryEnabled: true, state: "XX" } })).status).toBe(400);
    expect((await callRoute(customPost, f.agent, { method: "POST", body: { date: "2026-12-24", name: "Heiligabend" } })).status).toBe(403);
  });

  it("Richtlinien ohne Feiertage (24/7) und Pausen über Feiertage", async () => {
    await saveSlaPolicy(f.adminCtx, f.sla.id, {
      name: "Standard",
      isDefault: true,
      timezone: "Europe/Berlin",
      workdays: [1, 2, 3, 4, 5],
      dayStartMinutes: 480,
      dayEndMinutes: 1020,
      observeHolidays: false,
      targets: Object.entries(SLA_TARGETS).map(([priority, t]) => ({ priority: priority as keyof typeof SLA_TARGETS, ...t })),
    });
    const t = await newTicket();
    expect((await due(t.id)).firstResponse).toBe("2026-12-25T10:00:00.000Z");

    // Wieder mit Feiertagen; Pause von Mi 23.12. bis Mo 28.12. zählt nur die Werktage (24.12.: 9 h).
    await saveSlaPolicy(f.adminCtx, f.sla.id, {
      name: "Standard",
      isDefault: true,
      timezone: "Europe/Berlin",
      workdays: [1, 2, 3, 4, 5],
      dayStartMinutes: 480,
      dayEndMinutes: 1020,
      observeHolidays: true,
      targets: Object.entries(SLA_TARGETS).map(([priority, t]) => ({ priority: priority as keyof typeof SLA_TARGETS, ...t })),
    });
    const paused = await createTicket(f.agentCtx, createTicketSchema.parse({ subject: "Wartet", descriptionHtml: html("x"), organizationId: f.orgB.id, priority: "NORMAL" }), new Date("2026-12-23T16:00:00Z"));
    await updateTicket(f.agentCtx, paused.id, { status: "PENDING" }, new Date("2026-12-23T16:00:00Z"));
    await updateTicket(f.agentCtx, paused.id, { status: "OPEN" }, new Date("2026-12-28T07:00:00Z"));
    expect((await prisma.ticket.findUniqueOrThrow({ where: { id: paused.id } })).slaPausedMinutes).toBe(540);
  });
});
