import { describe, expect, it } from "vitest";
import { schedulePresets, toLocalInputValue } from "./schedule-presets";

const local = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min);

describe("Später senden: Vorschläge", () => {
  it("Donnerstag: morgen (Freitag) 8:00 und Montag 8:00", () => {
    const presets = schedulePresets(local(2026, 10, 22, 16, 30));
    expect(presets.map((p) => [p.key, toLocalInputValue(p.at)])).toEqual([
      ["tomorrow", "2026-10-23T08:00"],
      ["monday", "2026-10-26T08:00"],
    ]);
  });

  it("Sonntag: „morgen“ ist der Montag – kein doppelter Vorschlag", () => {
    expect(schedulePresets(local(2026, 10, 25, 20)).map((p) => p.key)).toEqual(["tomorrow"]);
  });

  it("Montag: der Montag der nächsten Woche", () => {
    const presets = schedulePresets(local(2026, 10, 26, 9));
    expect(toLocalInputValue(presets.find((p) => p.key === "monday")!.at)).toBe("2026-11-02T08:00");
  });

  it("über den Monatswechsel", () => {
    expect(toLocalInputValue(schedulePresets(local(2026, 10, 31, 12))[0]!.at)).toBe("2026-11-01T08:00");
  });
});
