import { describe, expect, it } from "vitest";
import { ValidationError } from "@/lib/errors";
import { buildHolidayCalendar } from "@/modules/tickets/holidays";
import { applySlaSection, formatBusinessDuration, formatBusinessHours, formatWorkdays, slaPromise } from "@/modules/tickets/sla-promise";
import { quotaPeriodRange } from "@/modules/time/quota";
import { reachedThresholds } from "@/modules/time/quota-alerts";
import { ticketBusinessMinutes } from "./metrics";
import { bucketFor, bucketRanges, percentile, previousPeriod, resolvePeriod, share } from "./period";

const BH = { timezone: "Europe/Berlin", workdays: [1, 2, 3, 4, 5], dayStartMinutes: 8 * 60, dayEndMinutes: 17 * 60 };
const at = (iso: string) => new Date(iso);

describe("Auswertung: Zeiträume", () => {
  const now = at("2026-10-24T10:30:00Z"); // Samstag, 12:30 Uhr in Berlin

  it("rechnet die festen Zeiträume in Berliner Kalendertagen (einschließlich heute)", () => {
    const p7 = resolvePeriod({ period: "7d" }, now);
    expect(p7).toMatchObject({ fromDay: "2026-10-18", toDay: "2026-10-24", days: 7, bucket: "day", label: "18.10.2026 – 24.10.2026" });
    expect(p7.from).toEqual(at("2026-10-17T22:00:00Z"));
    expect(p7.to).toEqual(at("2026-10-24T22:00:00Z"));
    expect(resolvePeriod({ period: "30d" }, now)).toMatchObject({ fromDay: "2026-09-25", days: 30 });
    expect(resolvePeriod({ period: "90d" }, now)).toMatchObject({ fromDay: "2026-07-27", days: 90, bucket: "day" });
    expect(resolvePeriod({ period: "month" }, now)).toMatchObject({ fromDay: "2026-10-01", toDay: "2026-10-24" });
    expect(resolvePeriod({ period: "quarter" }, now)).toMatchObject({ fromDay: "2026-10-01" });
    expect(resolvePeriod({ period: "year" }, now)).toMatchObject({ fromDay: "2026-01-01", bucket: "week" });
  });

  it("übersteht die Zeitumstellung: der 25.10.2026 hat 25 Stunden", () => {
    const p = resolvePeriod({ period: "custom", from: "2026-10-25", to: "2026-10-25" }, now);
    expect(p.from).toEqual(at("2026-10-24T22:00:00Z"));
    expect(p.to).toEqual(at("2026-10-25T23:00:00Z"));
    expect(p.days).toBe(1);
  });

  it("prüft freie Zeiträume", () => {
    expect(() => resolvePeriod({ period: "custom", from: "2026-10-10" }, now)).toThrow(ValidationError);
    expect(() => resolvePeriod({ period: "custom", from: "2026-10-10", to: "2026-10-01" }, now)).toThrow("Enddatum");
    expect(() => resolvePeriod({ period: "custom", from: "2020-01-01", to: "2026-01-01" }, now)).toThrow("höchstens");
    expect(() => resolvePeriod({ period: "custom", from: "2026-02-30", to: "2026-03-01" }, now)).toThrow(ValidationError);
  });

  it("liefert den gleich langen Vergleichszeitraum davor", () => {
    const p = resolvePeriod({ period: "7d" }, now);
    expect(previousPeriod(p)).toEqual({ from: at("2026-10-10T22:00:00Z"), to: p.from });
  });

  it("teilt den Verlauf in Tage, Wochen (ab Montag) und Monate", () => {
    expect(bucketFor(92)).toBe("day");
    expect(bucketFor(93)).toBe("week");
    expect(bucketFor(401)).toBe("month");
    const days = bucketRanges(resolvePeriod({ period: "7d" }, now));
    expect(days.map((b) => b.key)).toEqual(["2026-10-18", "2026-10-19", "2026-10-20", "2026-10-21", "2026-10-22", "2026-10-23", "2026-10-24"]);
    expect(days[0]!.label).toBe("18.10.");
    const weeks = bucketRanges(resolvePeriod({ period: "custom", from: "2026-01-01", to: "2026-06-30" }, now));
    expect(weeks[0]).toMatchObject({ key: "2026-01-01", label: "KW 1" });
    expect(weeks[1]!.key).toBe("2026-01-05"); // Montag
    expect(weeks.at(-1)!.end).toEqual(at("2026-06-30T22:00:00Z"));
    const months = bucketRanges(resolvePeriod({ period: "custom", from: "2025-01-15", to: "2026-03-10" }, now));
    expect(months.map((m) => m.key).slice(0, 2)).toEqual(["2025-01-15", "2025-02-01"]);
    expect(months).toHaveLength(15);
  });

  it("rechnet Anteile und Perzentile wie PostgreSQL (percentile_cont)", () => {
    expect(share(1, 3)).toBe(33.3);
    expect(share(0, 0)).toBeNull();
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([10, 20, 30, 40], 0.5)).toBe(25);
    expect(percentile([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 0.9)).toBe(91);
  });
});

describe("Auswertung: Geschäftsminuten", () => {
  it("zählt die Erstreaktion nur in der Geschäftszeit (über Nacht und Wochenende)", () => {
    // Freitag 16:30 → Montag 9:00 (Berlin): 30 + 60 Geschäftsminuten
    const t = { createdAt: at("2026-10-23T14:30:00Z"), firstRespondedAt: at("2026-10-26T08:00:00Z"), solvedAt: null, slaPausedMinutes: 0 };
    expect(ticketBusinessMinutes(t, BH)).toEqual({ firstResponse: 90, resolution: null });
  });

  it("zieht pausierte Zeit von der Lösungszeit ab und rechnet ohne Richtlinie in Kalenderminuten", () => {
    const t = { createdAt: at("2026-10-20T07:00:00Z"), firstRespondedAt: at("2026-10-20T07:30:00Z"), solvedAt: at("2026-10-21T09:00:00Z"), slaPausedMinutes: 120 };
    // Di 9:00 → Mi 11:00 = 8 h + 3 h = 660 Geschäftsminuten, abzüglich 120 pausiert
    expect(ticketBusinessMinutes(t, BH)).toEqual({ firstResponse: 30, resolution: 540 });
    expect(ticketBusinessMinutes(t, null)).toEqual({ firstResponse: 30, resolution: 1560 - 120 });
  });

  it("überspringt Feiertage – Median und P90 über mehrere Tickets", () => {
    const holidays = buildHolidayCalendar({ statutoryEnabled: true, state: null, custom: [] });
    const withHolidays = { ...BH, holidays };
    // 2. Oktober (Fr) 16:00 → 5. Oktober (Mo) 9:00: Der 3. Oktober ist ein Samstag – 60 + 60 Minuten.
    // 30. September (Mi) 16:00 → 2. Oktober (Fr) 8:30: 60 + 540 + 30 = 630 Minuten.
    // 2. Oktober 2025 (Do) 16:00 → 6. Oktober (Mo) 8:15 – 3.10. Feiertag (Fr): 60 + 15 = 75 Minuten.
    const minutes = [
      ticketBusinessMinutes({ createdAt: at("2026-10-02T14:00:00Z"), firstRespondedAt: at("2026-10-05T07:00:00Z"), solvedAt: null, slaPausedMinutes: 0 }, withHolidays).firstResponse!,
      ticketBusinessMinutes({ createdAt: at("2026-09-30T14:00:00Z"), firstRespondedAt: at("2026-10-02T06:30:00Z"), solvedAt: null, slaPausedMinutes: 0 }, withHolidays).firstResponse!,
      ticketBusinessMinutes({ createdAt: at("2025-10-02T14:00:00Z"), firstRespondedAt: at("2025-10-06T06:15:00Z"), solvedAt: null, slaPausedMinutes: 0 }, withHolidays).firstResponse!,
    ];
    expect(minutes).toEqual([120, 630, 75]);
    expect(percentile(minutes, 0.5)).toBe(120);
    expect(percentile(minutes, 0.9)).toBe(528);
  });
});

describe("Kontingente", () => {
  it("meldet 80 % und 100 % (Schwelle eingeschlossen)", () => {
    expect(reachedThresholds(479, 600)).toEqual([]);
    expect(reachedThresholds(480, 600)).toEqual([80]);
    expect(reachedThresholds(600, 600)).toEqual([80, 100]);
    expect(reachedThresholds(900, 600)).toEqual([80, 100]);
    expect(reachedThresholds(10, 0)).toEqual([]);
  });

  it("legt die Periode in Berliner Kalendertagen fest – auch an Monats- und Jahresgrenzen", () => {
    const contract = { validFrom: new Date("2026-03-15T00:00:00Z"), validTo: null };
    // 31.12.2026, 23:30 Uhr in Berlin = 22:30 UTC: noch Dezember bzw. 4. Quartal
    const late = at("2026-12-31T22:30:00Z");
    expect(quotaPeriodRange("MONTH", late, contract)).toEqual({ start: at("2026-12-01T00:00:00Z"), end: at("2027-01-01T00:00:00Z") });
    expect(quotaPeriodRange("QUARTER", late, contract)).toEqual({ start: at("2026-10-01T00:00:00Z"), end: at("2027-01-01T00:00:00Z") });
    // 1.1.2027, 0:30 Uhr in Berlin = 31.12., 23:30 UTC: schon das neue Jahr
    expect(quotaPeriodRange("YEAR", at("2026-12-31T23:30:00Z"), contract)).toEqual({ start: at("2027-01-01T00:00:00Z"), end: at("2028-01-01T00:00:00Z") });
    expect(quotaPeriodRange("TOTAL", late, { validFrom: contract.validFrom, validTo: new Date("2026-12-31T00:00:00Z") })).toEqual({ start: contract.validFrom, end: at("2027-01-01T00:00:00Z") });
    expect(quotaPeriodRange("NONE", late, contract)).toBeNull();
  });
});

describe("Antwortzeit-Versprechen", () => {
  it("nennt die Reaktionsfrist in Kundensprache", () => {
    expect(formatBusinessDuration(30, BH)).toBe("30 Minuten");
    expect(formatBusinessDuration(60, BH)).toBe("1 Stunde");
    expect(formatBusinessDuration(240, BH)).toBe("4 Stunden");
    expect(formatBusinessDuration(150, BH)).toBe("2,5 Stunden");
    expect(formatBusinessDuration(540, BH)).toBe("1 Arbeitstag");
    expect(formatBusinessDuration(1080, BH)).toBe("2 Arbeitstagen");
    expect(formatBusinessDuration(2880, { dayStartMinutes: 0, dayEndMinutes: 1440 })).toBe("2 Tagen");
  });

  it("beschreibt die Geschäftszeiten", () => {
    expect(formatBusinessHours(BH)).toBe("Mo–Fr 8:00–17:00 Uhr");
    expect(formatBusinessHours({ workdays: [1, 2, 3, 4, 5, 6, 7], dayStartMinutes: 0, dayEndMinutes: 1440 })).toBe("rund um die Uhr");
    expect(formatWorkdays([1, 3, 5])).toBe("Mo, Mi, Fr");
    expect(formatWorkdays([6, 1, 2, 3, 4, 5])).toBe("Mo–Sa");
  });

  it("gilt je Priorität und entfällt ohne Richtlinie", () => {
    const policy = { ...BH, targets: [{ priority: "HIGH" as const, firstResponseMinutes: 120 }] };
    expect(slaPromise(policy, "HIGH")).toEqual({ firstResponse: "2 Stunden", businessHours: "Mo–Fr 8:00–17:00 Uhr", firstResponseMinutes: 120 });
    expect(slaPromise(policy, "LOW")).toBeNull();
    expect(slaPromise(null, "HIGH")).toBeNull();
  });

  it("blendet den Abschnitt {{#sla}} … {{/sla}} ohne Versprechen aus", () => {
    const html = "<p>Danke.</p><p>{{#sla}}Antwort in {{sla.firstResponse}}.{{/sla}}</p><p>Gruß {{#sla}}(SLA){{/sla}}</p>";
    expect(applySlaSection(html, true)).toBe("<p>Danke.</p><p>Antwort in {{sla.firstResponse}}.</p><p>Gruß (SLA)</p>");
    expect(applySlaSection(html, false)).toBe("<p>Danke.</p><p>Gruß </p>");
    expect(applySlaSection("<p>{{#sla}}offen</p>", false)).toBe("<p>offen</p>");
  });
});
