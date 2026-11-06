import { afterEach, describe, expect, it, vi } from "vitest";
import { stripTeamViewerPrefix, TeamViewerClient } from "./client";
import { bookingDescription, connectionMinutes, deviceKey, matchOrganization, normalizeName, pickTicket, type TicketCandidate } from "./direct";

const orgs = [
  { id: "o1", name: "Bodenjäger GmbH & Co. KG" },
  { id: "o2", name: "Müller AG" },
  { id: "o3", name: "Müller GmbH" },
];
const base = { deviceOrganizationId: null, remoteControlId: null, deviceName: null, groupName: null, agentIds: new Map<string, string>(), organizations: orgs };

describe("Direktverbindungen – Kunde zuordnen", () => {
  it("normalisiert Namen ohne Rechtsform und Satzzeichen", () => {
    expect(normalizeName("Bodenjäger GmbH & Co. KG")).toBe("bodenjäger");
    expect(normalizeName("  BODENJÄGER ")).toBe("bodenjäger");
  });
  it("früher zugeordnetes Gerät geht vor", () => {
    expect(matchOrganization({ ...base, deviceOrganizationId: "o2", groupName: "Bodenjäger" })).toEqual({ organizationId: "o2", matchedBy: "DEVICE" });
  });
  it("TeamViewer-ID vom Monitoring-Agenten – aus der Computerliste oder als eingetippter Gerätename", () => {
    const agentIds = new Map([["123456789", "o1"]]);
    expect(matchOrganization({ ...base, agentIds, remoteControlId: "123456789" })).toEqual({ organizationId: "o1", matchedBy: "AGENT" });
    expect(matchOrganization({ ...base, agentIds, deviceName: "123 456 789" })).toEqual({ organizationId: "o1", matchedBy: "AGENT" });
  });
  it("Gruppenname nur bei eindeutigem Treffer", () => {
    expect(matchOrganization({ ...base, groupName: "Bodenjäger" })).toEqual({ organizationId: "o1", matchedBy: "GROUP" });
    expect(matchOrganization({ ...base, groupName: "Müller" })).toBeNull();
    expect(matchOrganization({ ...base, groupName: "AG" })).toBeNull();
    expect(matchOrganization(base)).toBeNull();
  });
});

describe("Direktverbindungen – Ticket vorschlagen", () => {
  const start = new Date("2026-11-05T10:00:00Z");
  const end = new Date("2026-11-05T10:40:00Z");
  const t = (id: string, patch: Partial<TicketCandidate> = {}): TicketCandidate => ({
    id,
    status: "OPEN",
    assigneeId: null,
    createdAt: new Date("2026-11-03T08:00:00Z"),
    updatedAt: new Date("2026-11-05T09:00:00Z"),
    solvedAt: null,
    ...patch,
  });
  it("bevorzugt das Ticket des Mitarbeiters", () => {
    expect(pickTicket([t("a"), t("b", { assigneeId: "u1" })], { userId: "u1", startedAt: start, endedAt: end })).toBe("b");
  });
  it("kein Vorschlag bei Gleichstand ohne klaren Bezug", () => {
    expect(pickTicket([t("a"), t("b")], { userId: "u1", startedAt: start, endedAt: end })).toBeNull();
  });
  it("ein einziges passendes Ticket wird vorgeschlagen", () => {
    expect(pickTicket([t("a")], { userId: null, startedAt: start, endedAt: end })).toBe("a");
  });
  it("Tickets, die später entstanden oder lange vorher gelöst wurden, passen nicht", () => {
    expect(pickTicket([t("a", { createdAt: new Date("2026-11-06T08:00:00Z") })], { userId: null, startedAt: start, endedAt: end })).toBeNull();
    expect(pickTicket([t("a", { status: "SOLVED", solvedAt: new Date("2026-11-01T08:00:00Z") })], { userId: null, startedAt: start, endedAt: end })).toBeNull();
  });
  it("Dauer, Geräteschlüssel und Tätigkeit", () => {
    expect(connectionMinutes(start, end)).toBe(40);
    expect(connectionMinutes(start, new Date(start.getTime() + 61_000))).toBe(2);
    expect(deviceKey("475705308", "SRV01")).toBe("475705308");
    expect(deviceKey(null, " SRV01 ")).toBe("name:srv01");
    expect(deviceKey(null, null)).toBeNull();
    expect(bookingDescription({ deviceName: "SRV01", groupName: "Bodenjäger" }, 1042)).toBe("Fernwartung (TeamViewer, SRV01) zu #1042");
  });
});

describe("TeamViewer-Client – Verbindungsberichte und Computerliste", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("entfernt Präfixe von IDs", () => {
    expect(stripTeamViewerPrefix("d475705308")).toBe("475705308");
    expect(stripTeamViewerPrefix("r123 456 789")).toBe("123456789");
    expect(stripTeamViewerPrefix("u12-34")).toBe("1234");
    expect(stripTeamViewerPrefix("abc")).toBeNull();
  });

  it("liest seitenweise mit next_offset und prüft die Einträge", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(url);
        const second = url.includes("offset_id=");
        const body = second
          ? { records: [{ id: "c2", userid: "u1", deviceid: 2, start_date: "2026-11-05T11:00:00Z", end_date: "2026-11-05T11:30:00Z" }], records_remaining: 0 }
          : {
              records: [
                { id: "c1", userid: "u1", username: "Anna", deviceid: "d1", devicename: "SRV01", groupname: "Bodenjäger", start_date: "2026-11-05T10:00:00Z", end_date: "2026-11-05T10:20:00Z", notes: "Drucker" },
                { id: "kaputt" },
              ],
              records_remaining: 1,
              next_offset: "abc",
            };
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    const tv = new TeamViewerClient("token-1234567890", "https://webapi.example");
    const result = await tv.listConnections(new Date("2026-11-01T00:00:00.123Z"), new Date("2026-11-06T00:00:00Z"));
    expect(result.complete).toBe(true);
    expect(result.records.map((r) => r.id)).toEqual(["c1", "c2"]);
    expect(result.records[0]).toMatchObject({ deviceId: "1", deviceName: "SRV01", groupName: "Bodenjäger", notes: "Drucker", userName: "Anna" });
    expect(result.records[1]!.deviceId).toBe("2");
    expect(calls[0]).toContain("from_date=2026-11-01T00%3A00%3A00Z");
    expect(calls[1]).toContain("offset_id=abc");
  });

  it("Computerliste: Geräte-ID und TeamViewer-ID ohne Präfix", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ devices: [{ device_id: "d9", remotecontrol_id: "r123456789", alias: "SRV01" }, { alias: "ohne ID" }] }), { status: 200 })));
    const tv = new TeamViewerClient("token-1234567890", "https://webapi.example");
    expect(await tv.listDevices()).toEqual([{ deviceId: "9", remoteControlId: "123456789", alias: "SRV01" }]);
  });
});
