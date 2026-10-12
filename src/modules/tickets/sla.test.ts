import { describe, expect, it } from "vitest";
import { addBusinessMinutes, businessMinutesBetween, computeSlaDueDates, slaState, type BusinessHours, type SlaPolicyLike } from "./sla";

const BH: BusinessHours = { timezone: "Europe/Berlin", workdays: [1, 2, 3, 4, 5], dayStartMinutes: 480, dayEndMinutes: 1020 };
const utc = (iso: string) => new Date(iso);

describe("addBusinessMinutes", () => {
  it("rechnet innerhalb eines Arbeitstags", () => {
    // Mo 14.10.2030 09:00 MESZ + 4 h = 13:00 MESZ
    expect(addBusinessMinutes(utc("2030-10-14T07:00:00Z"), 240, BH).toISOString()).toBe("2030-10-14T11:00:00.000Z");
  });

  it("überspringt Feierabend und Wochenende", () => {
    // Fr 16:00 + 2 h → Mo 09:00
    expect(addBusinessMinutes(utc("2030-10-18T14:00:00Z"), 120, BH).toISOString()).toBe("2030-10-21T07:00:00.000Z");
    // Sa 12:00 + 30 min → Mo 08:30
    expect(addBusinessMinutes(utc("2030-10-19T10:00:00Z"), 30, BH).toISOString()).toBe("2030-10-21T06:30:00.000Z");
  });

  it("beginnt vor Geschäftsbeginn erst um 8 Uhr und nach Feierabend am nächsten Tag", () => {
    expect(addBusinessMinutes(utc("2030-10-14T04:00:00Z"), 60, BH).toISOString()).toBe("2030-10-14T07:00:00.000Z");
    expect(addBusinessMinutes(utc("2030-10-14T18:00:00Z"), 60, BH).toISOString()).toBe("2030-10-15T07:00:00.000Z");
  });

  it("bleibt über die Zeitumstellung hinweg bei lokalen Geschäftszeiten", () => {
    // Fr 25.10.2030 16:00 MESZ + 2 h → Mo 28.10. 09:00 MEZ (= 08:00 UTC, nicht 07:00)
    expect(addBusinessMinutes(utc("2030-10-25T14:00:00Z"), 120, BH).toISOString()).toBe("2030-10-28T08:00:00.000Z");
  });

  it("verteilt lange Fristen über mehrere Tage", () => {
    // 24 Geschäftsstunden ab Mo 09:00 → Mi 15:00
    expect(addBusinessMinutes(utc("2030-10-14T07:00:00Z"), 1440, BH).toISOString()).toBe("2030-10-16T13:00:00.000Z");
  });

  it("rechnet mit Geschäftszeit bis Tagesende (24:00) und rund um die Uhr", () => {
    const allDay: BusinessHours = { timezone: "Europe/Berlin", workdays: [1, 2, 3, 4, 5, 6, 7], dayStartMinutes: 0, dayEndMinutes: 1440 };
    // Rund um die Uhr: Geschäftszeit = Uhrzeit, auch über Mitternacht und das Wochenende.
    expect(addBusinessMinutes(new Date("2030-10-18T21:00:00Z"), 600, allDay).toISOString()).toBe("2030-10-19T07:00:00.000Z");
    expect(businessMinutesBetween(new Date("2030-10-18T21:00:00Z"), new Date("2030-10-19T07:00:00Z"), allDay)).toBe(600);
    // Spätschicht 16–24 Uhr (Berlin, Sommerzeit = UTC+2): 22:00 + 3 h → 2 h heute, 1 h am nächsten Arbeitstag ab 16 Uhr.
    const late: BusinessHours = { timezone: "Europe/Berlin", workdays: [1, 2, 3, 4, 5], dayStartMinutes: 960, dayEndMinutes: 1440 };
    expect(addBusinessMinutes(new Date("2030-10-14T20:00:00Z"), 180, late).toISOString()).toBe("2030-10-15T15:00:00.000Z");
    expect(businessMinutesBetween(new Date("2030-10-14T20:00:00Z"), new Date("2030-10-15T15:00:00Z"), late)).toBe(180);
  });

  it("lehnt ungültige Geschäftszeiten ab und lässt 0 Minuten unverändert", () => {
    expect(() => addBusinessMinutes(new Date(), 10, { ...BH, workdays: [] })).toThrow();
    const start = utc("2030-10-19T10:00:00Z");
    expect(addBusinessMinutes(start, 0, BH)).toBe(start);
  });
});

describe("businessMinutesBetween", () => {
  it("zählt nur Geschäftszeit", () => {
    expect(businessMinutesBetween(utc("2030-10-14T08:00:00Z"), utc("2030-10-14T10:00:00Z"), BH)).toBe(120);
    // Fr 16:00 bis Mo 09:00 = 1 h + 1 h
    expect(businessMinutesBetween(utc("2030-10-18T14:00:00Z"), utc("2030-10-21T07:00:00Z"), BH)).toBe(120);
    expect(businessMinutesBetween(utc("2030-10-19T08:00:00Z"), utc("2030-10-20T20:00:00Z"), BH)).toBe(0);
    expect(businessMinutesBetween(utc("2030-10-14T10:00:00Z"), utc("2030-10-14T08:00:00Z"), BH)).toBe(0);
  });

  it("ist die Umkehrung von addBusinessMinutes", () => {
    const start = utc("2030-10-16T09:17:00Z");
    for (const minutes of [1, 59, 240, 541, 3000]) {
      expect(businessMinutesBetween(start, addBusinessMinutes(start, minutes, BH), BH)).toBe(minutes);
    }
  });
});

describe("computeSlaDueDates und slaState", () => {
  const policy: SlaPolicyLike = { ...BH, id: "p", targets: [{ priority: "HIGH", firstResponseMinutes: 60, resolutionMinutes: 480 }] };
  const created = utc("2030-10-14T07:00:00Z");

  it("liefert keine Fristen ohne Richtlinie oder ohne Ziel für die Priorität", () => {
    expect(computeSlaDueDates(null, "HIGH", created)).toEqual({ firstResponseDueAt: null, resolutionDueAt: null });
    expect(computeSlaDueDates(policy, "LOW", created)).toEqual({ firstResponseDueAt: null, resolutionDueAt: null });
    expect(computeSlaDueDates(policy, "HIGH", created).resolutionDueAt?.toISOString()).toBe("2030-10-14T15:00:00.000Z");
  });

  it("leitet den Zustand ab", () => {
    const due = computeSlaDueDates(policy, "HIGH", created);
    const base = { status: "OPEN", ...due, firstRespondedAt: null, slaPausedAt: null, solvedAt: null };
    expect(slaState(base, utc("2030-10-14T07:10:00Z"))).toMatchObject({ state: "atRisk", kind: "firstResponse" });
    expect(slaState(base, utc("2030-10-14T08:30:00Z"))).toMatchObject({ state: "breached", kind: "firstResponse" });
    const responded = { ...base, firstRespondedAt: utc("2030-10-14T07:30:00Z") };
    expect(slaState(responded, utc("2030-10-14T08:30:00Z"))).toMatchObject({ state: "ok", kind: "resolution" });
    expect(slaState(responded, utc("2030-10-14T12:00:00Z")).state).toBe("atRisk");
    expect(slaState(responded, utc("2030-10-14T15:00:01Z")).state).toBe("breached");
    expect(slaState({ ...responded, status: "PENDING", slaPausedAt: utc("2030-10-14T09:00:00Z") }, utc("2030-10-20T09:00:00Z")).state).toBe("paused");
    expect(slaState({ ...responded, status: "SOLVED", solvedAt: utc("2030-10-14T14:00:00Z") }).state).toBe("met");
    expect(slaState({ ...responded, status: "CLOSED", solvedAt: utc("2030-10-15T14:00:00Z") }).state).toBe("breached");
    expect(slaState({ ...base, firstResponseDueAt: null, resolutionDueAt: null }).state).toBe("none");
    // Gefährdet, sobald eine der beiden Fristen ihre Schwelle erreicht – auch wenn die nächste Frist noch Luft hat.
    const wide = { ...base, firstResponseDueAt: utc("2030-10-14T12:00:00Z"), resolutionDueAt: utc("2030-10-14T13:00:00Z") };
    expect(slaState(wide, utc("2030-10-14T10:00:00Z"))).toMatchObject({ state: "atRisk", kind: "resolution" });
    // Eine ausstehende erste Reaktion läuft auch während einer Pause weiter.
    const pausedNoReply = { ...base, status: "PENDING", slaPausedAt: utc("2030-10-14T07:05:00Z") };
    expect(slaState(pausedNoReply, utc("2030-10-14T07:30:00Z"))).toMatchObject({ state: "atRisk", kind: "firstResponse" });
    expect(slaState(pausedNoReply, utc("2030-10-14T09:00:00Z"))).toMatchObject({ state: "breached", kind: "firstResponse" });
  });
});
