import { describe, expect, it } from "vitest";
import { addWorkdays, isWithinBusinessHours } from "@/modules/automation/evaluate";
import { buildHolidayCalendar, easterSunday, NO_HOLIDAYS, repentanceDay, statutoryHolidays, type GermanState } from "./holidays";
import { addBusinessMinutes, businessMinutesBetween, type BusinessHours } from "./sla";

const names = (year: number, state: GermanState | null) => statutoryHolidays(year, state).map((h) => `${h.date} ${h.name}`);

describe("Ostersonntag", () => {
  it.each([
    [1818, "03-22"],
    [1943, "04-25"],
    [2000, "04-23"],
    [2019, "04-21"],
    [2024, "03-31"],
    [2025, "04-20"],
    [2026, "04-05"],
    [2027, "03-28"],
    [2038, "04-25"],
    [2285, "03-22"],
  ])("%i: %s", (year, expected) => {
    const { month, day } = easterSunday(year);
    expect(`${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`).toBe(expected);
  });
});

describe("gesetzliche Feiertage", () => {
  it("bundesweit 2026 – mit den von Ostern abhängigen Tagen", () => {
    expect(names(2026, null)).toEqual([
      "2026-01-01 Neujahr",
      "2026-04-03 Karfreitag",
      "2026-04-06 Ostermontag",
      "2026-05-01 Tag der Arbeit",
      "2026-05-14 Christi Himmelfahrt",
      "2026-05-25 Pfingstmontag",
      "2026-10-03 Tag der Deutschen Einheit",
      "2026-12-25 1. Weihnachtstag",
      "2026-12-26 2. Weihnachtstag",
    ]);
  });

  it("je Bundesland: Fronleichnam, Allerheiligen, Reformationstag, Heilige Drei Könige", () => {
    const nw = names(2026, "NW");
    expect(nw).toContain("2026-06-04 Fronleichnam");
    expect(nw).toContain("2026-11-01 Allerheiligen");
    expect(nw.some((n) => n.includes("Reformationstag"))).toBe(false);
    expect(names(2026, "BY")).toContain("2026-01-06 Heilige Drei Könige");
    expect(names(2026, "NI")).toContain("2026-10-31 Reformationstag");
    expect(names(2017, "NI").some((n) => n.includes("Reformationstag"))).toBe(false);
    expect(names(2026, "SL")).toContain("2026-08-15 Mariä Himmelfahrt");
    expect(names(2026, "TH")).toContain("2026-09-20 Weltkindertag");
    expect(names(2026, "BE")).toContain("2026-03-08 Internationaler Frauentag");
    expect(names(2022, "MV").some((n) => n.includes("Frauentag"))).toBe(false);
    expect(names(2026, "BB")).toEqual(expect.arrayContaining(["2026-04-05 Ostersonntag", "2026-05-24 Pfingstsonntag"]));
    expect(names(2026, "HH")).toHaveLength(10);
  });

  it("Buß- und Bettag: Mittwoch vor dem 23. November (nur Sachsen)", () => {
    expect(repentanceDay(2023)).toBe("2023-11-22");
    expect(repentanceDay(2024)).toBe("2024-11-20");
    expect(repentanceDay(2025)).toBe("2025-11-19");
    expect(repentanceDay(2026)).toBe("2026-11-18");
    expect(repentanceDay(2028)).toBe("2028-11-22");
    expect(names(2026, "SN")).toContain("2026-11-18 Buß- und Bettag");
    expect(names(2026, "BY").some((n) => n.includes("Buß"))).toBe(false);
  });
});

describe("Feiertagskalender", () => {
  it("verbindet gesetzliche und eigene Tage; jährliche eigene Tage gelten in jedem Jahr", () => {
    const calendar = buildHolidayCalendar({
      statutoryEnabled: true,
      state: null,
      custom: [
        { date: "2026-12-24", name: "Heiligabend", recurring: true },
        { date: "2026-12-31", name: "Silvester", recurring: false },
        { date: "2024-02-29", name: "Schalttag", recurring: true },
      ],
    });
    expect(calendar.isHoliday("2027-12-24")).toBe(true);
    expect(calendar.isHoliday("2026-12-31")).toBe(true);
    expect(calendar.isHoliday("2027-12-31")).toBe(false);
    expect(calendar.isHoliday("2028-02-29")).toBe(true);
    expect(calendar.holidaysIn(2027).some((h) => h.date === "2027-02-28" || h.name === "Schalttag")).toBe(false);
    expect(calendar.isHoliday("2026-10-03")).toBe(true);
    expect(calendar.holidaysIn(2026).filter((h) => h.source === "custom").map((h) => h.date)).toEqual(["2026-12-24", "2026-12-31"]);
  });

  it("ohne gesetzliche Feiertage nur eigene Tage", () => {
    const calendar = buildHolidayCalendar({ statutoryEnabled: false, state: "BY", custom: [{ date: "2026-08-14", name: "Betriebsausflug", recurring: false }] });
    expect(calendar.isHoliday("2026-12-25")).toBe(false);
    expect(calendar.isHoliday("2026-08-14")).toBe(true);
  });
});

describe("SLA über Feiertage", () => {
  const holidays = buildHolidayCalendar({ statutoryEnabled: true, state: null, custom: [] });
  const BH: BusinessHours = { timezone: "Europe/Berlin", workdays: [1, 2, 3, 4, 5], dayStartMinutes: 480, dayEndMinutes: 1020, holidays };
  const plain: BusinessHours = { ...BH, holidays: null };

  it("überspringt Weihnachten: Do 24.12.2026 16:00 + 2 h = Mo 28.12. 09:00", () => {
    expect(addBusinessMinutes(new Date("2026-12-24T15:00:00Z"), 120, BH).toISOString()).toBe("2026-12-28T08:00:00.000Z");
    // Ohne Feiertage wäre es Freitag, der 1. Weihnachtstag.
    expect(addBusinessMinutes(new Date("2026-12-24T15:00:00Z"), 120, plain).toISOString()).toBe("2026-12-25T08:00:00.000Z");
  });

  it("zählt über Ostern nur Werktage: Do 02.04.2026 16:00 bis Di 07.04. 09:00 = 2 h", () => {
    expect(businessMinutesBetween(new Date("2026-04-02T14:00:00Z"), new Date("2026-04-07T07:00:00Z"), BH)).toBe(120);
    expect(businessMinutesBetween(new Date("2026-04-02T14:00:00Z"), new Date("2026-04-07T07:00:00Z"), plain)).toBe(120 + 2 * 540);
  });

  it("beginnt ein Ticket an einem Feiertag, läuft die Frist ab dem nächsten Werktag", () => {
    // Fr 01.05.2026 (Tag der Arbeit) 10:00 + 30 min → Mo 04.05. 08:30 MESZ
    expect(addBusinessMinutes(new Date("2026-05-01T08:00:00Z"), 30, BH).toISOString()).toBe("2026-05-04T06:30:00.000Z");
  });

  it("bleibt die Umkehrung von addBusinessMinutes", () => {
    const start = new Date("2026-12-22T09:15:00Z");
    for (const minutes of [1, 59, 540, 1000, 3000]) {
      expect(businessMinutesBetween(start, addBusinessMinutes(start, minutes, BH), BH)).toBe(minutes);
    }
  });

  it("eigene Tage des Bundeslands und durchgehende Richtlinien", () => {
    const nw: BusinessHours = { ...BH, holidays: buildHolidayCalendar({ statutoryEnabled: true, state: "NW", custom: [] }) };
    // Mi 03.06.2026 16:00 + 2 h → Fronleichnam (Do) übersprungen → Fr 05.06. 09:00 MESZ
    expect(addBusinessMinutes(new Date("2026-06-03T14:00:00Z"), 120, nw).toISOString()).toBe("2026-06-05T07:00:00.000Z");
    const allDay: BusinessHours = { timezone: "Europe/Berlin", workdays: [1, 2, 3, 4, 5, 6, 7], dayStartMinutes: 0, dayEndMinutes: 1440, holidays: NO_HOLIDAYS };
    expect(addBusinessMinutes(new Date("2026-12-24T23:00:00Z"), 60, allDay).toISOString()).toBe("2026-12-25T00:00:00.000Z");
  });

  it("Regeln: Werktage und Geschäftszeit ohne Feiertage", () => {
    // Mi 23.12.2026 15:00 + 2 Werktage: Do 24., (Fr 25. Feiertag), Mo 28.
    expect(addWorkdays(new Date("2026-12-23T14:00:00Z"), 2, BH).toISOString()).toBe("2026-12-28T14:00:00.000Z");
    expect(isWithinBusinessHours(new Date("2026-10-03T08:00:00Z"), { ...BH, workdays: [1, 2, 3, 4, 5, 6] })).toBe(false);
    expect(isWithinBusinessHours(new Date("2026-10-05T08:00:00Z"), BH)).toBe(true);
  });
});
