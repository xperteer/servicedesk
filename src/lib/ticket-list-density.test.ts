import { describe, expect, it } from "vitest";
import { hasUnansweredCustomerMessage, LIST_DENSITY_STORAGE_KEY, parseDensityStore, readDensity, resolveDensity, writeDensity } from "./ticket-list-density";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
}

const throwing = {
  getItem: () => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("QuotaExceededError");
  },
};

describe("Darstellung der Ticketliste", () => {
  it("Ohne eigene Wahl: Tabelle auf breiten, zweizeilig auf schmalen Bildschirmen", () => {
    expect(resolveDensity(null, false)).toBe("table");
    expect(resolveDensity(null, true)).toBe("twoLine");
    expect(resolveDensity("table", true)).toBe("table");
    expect(resolveDensity("twoLine", false)).toBe("twoLine");
  });

  it("speichert die Wahl je Benutzer", () => {
    const storage = memoryStorage();
    expect(readDensity(storage, "u1")).toBeNull();
    expect(writeDensity(storage, "u1", "twoLine")).toBe(true);
    expect(writeDensity(storage, "u2", "table")).toBe(true);
    expect(readDensity(storage, "u1")).toBe("twoLine");
    expect(readDensity(storage, "u2")).toBe("table");
    expect(readDensity(storage, "u3")).toBeNull();
    expect(readDensity(storage, null)).toBeNull();
    expect(JSON.parse(storage.data.get(LIST_DENSITY_STORAGE_KEY)!)).toEqual({ u1: "twoLine", u2: "table" });
  });

  it("verträgt unlesbare Inhalte und gesperrten Speicher", () => {
    expect(parseDensityStore("kein json")).toEqual({});
    expect(parseDensityStore("[1,2]")).toEqual({});
    expect(parseDensityStore('{"u1":"kompakt","u2":"twoLine"}')).toEqual({ u2: "twoLine" });
    const broken = memoryStorage({ [LIST_DENSITY_STORAGE_KEY]: "{kaputt" });
    expect(readDensity(broken, "u1")).toBeNull();
    expect(writeDensity(broken, "u1", "twoLine")).toBe(true);
    expect(readDensity(broken, "u1")).toBe("twoLine");
    expect(readDensity(throwing, "u1")).toBeNull();
    expect(writeDensity(throwing, "u1", "table")).toBe(false);
    expect(writeDensity(null, "u1", "table")).toBe(false);
  });
});

describe("Hinweis „Neue Nachricht“", () => {
  const t = (over: Partial<Parameters<typeof hasUnansweredCustomerMessage>[0]>) => hasUnansweredCustomerMessage({ status: "OPEN", lastCustomerMessageAt: null, lastAgentReplyAt: null, ...over });

  it("Kundennachricht nach der letzten Antwort (oder ohne Antwort)", () => {
    expect(t({ lastCustomerMessageAt: "2026-10-14T10:00:00Z" })).toBe(true);
    expect(t({ lastCustomerMessageAt: "2026-10-14T10:00:00Z", lastAgentReplyAt: "2026-10-14T09:00:00Z" })).toBe(true);
    expect(t({ lastCustomerMessageAt: new Date("2026-10-14T10:00:00Z"), lastAgentReplyAt: new Date("2026-10-14T11:00:00Z") })).toBe(false);
  });

  it("nicht ohne Kundennachricht, bei geschlossenen und gelöschten Tickets", () => {
    expect(t({})).toBe(false);
    expect(t({ lastAgentReplyAt: "2026-10-14T09:00:00Z" })).toBe(false);
    expect(t({ status: "CLOSED", lastCustomerMessageAt: "2026-10-14T10:00:00Z" })).toBe(false);
    expect(t({ lastCustomerMessageAt: "2026-10-14T10:00:00Z", deletedAt: "2026-10-14T12:00:00Z" })).toBe(false);
  });
});

describe("Dreizeilige Darstellung", () => {
  it("wird gespeichert und wieder gelesen", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    expect(writeDensity(storage, "u1", "threeLine")).toBe(true);
    expect(readDensity(storage, "u1")).toBe("threeLine");
  });
});
