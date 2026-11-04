import { describe, expect, it } from "vitest";
import { addDays, businessDay, startOfBusinessDay } from "./dates";

describe("Geschäftstage (Europe/Berlin)", () => {
  it("Tagesbeginn im Winter (UTC+1) und Sommer (UTC+2)", () => {
    expect(startOfBusinessDay("2026-11-04").toISOString()).toBe("2026-11-03T23:00:00.000Z");
    expect(startOfBusinessDay("2026-07-01").toISOString()).toBe("2026-06-30T22:00:00.000Z");
  });
  it("Tage addieren über Monats- und Jahresgrenzen", () => {
    expect(addDays("2026-11-01", -1)).toBe("2026-10-31");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
  it("kurz nach Mitternacht in Berlin zählt schon der neue Tag", () => {
    expect(businessDay(new Date("2026-11-03T23:30:00Z"))).toBe("2026-11-04");
  });
});
