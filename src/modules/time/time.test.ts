import { describe, expect, it } from "vitest";
import { deriveBillingStatus } from "./billing-status";
import { csvCell, decimal, toCsv } from "./csv";
import { quotaPeriodRange } from "./quota";
import { amountCents, roundBillableMinutes } from "./rounding";

describe("roundBillableMinutes", () => {
  const up15 = { mode: "UP" as const, incrementMinutes: 15, minimumMinutes: 0 };
  it("rundet auf volle Takte auf", () => {
    expect(roundBillableMinutes(1, up15)).toBe(15);
    expect(roundBillableMinutes(15, up15)).toBe(15);
    expect(roundBillableMinutes(16, up15)).toBe(30);
    expect(roundBillableMinutes(61, { ...up15, incrementMinutes: 6 })).toBe(66);
  });
  it("rundet kaufmännisch, aber nie auf null", () => {
    const nearest = { mode: "NEAREST" as const, incrementMinutes: 15, minimumMinutes: 0 };
    expect(roundBillableMinutes(7, nearest)).toBe(15);
    expect(roundBillableMinutes(22, nearest)).toBe(15);
    expect(roundBillableMinutes(23, nearest)).toBe(30);
  });
  it("beachtet Mindestdauer und lässt ohne Rundung die Dauer unverändert", () => {
    expect(roundBillableMinutes(10, { mode: "UP", incrementMinutes: 15, minimumMinutes: 30 })).toBe(30);
    expect(roundBillableMinutes(47, { mode: "NONE", incrementMinutes: 15, minimumMinutes: 0 })).toBe(47);
    expect(roundBillableMinutes(0, up15)).toBe(0);
    expect(roundBillableMinutes(-5, up15)).toBe(0);
  });
  it("berechnet Beträge in Cent", () => {
    expect(amountCents(30, 13000)).toBe(6500);
    expect(amountCents(20, 12500)).toBe(4167);
    expect(amountCents(0, 12500)).toBe(0);
  });
});

describe("deriveBillingStatus", () => {
  const e = (billable: boolean, status: "DRAFT" | "APPROVED" | "EXPORTED") => ({ billable, status });
  it("bildet den Gesamtstatus aus allen Buchungen", () => {
    expect(deriveBillingStatus([])).toBe("NO_TIME");
    expect(deriveBillingStatus([e(false, "DRAFT")])).toBe("NOT_BILLABLE");
    expect(deriveBillingStatus([e(true, "DRAFT"), e(true, "EXPORTED")])).toBe("OPEN");
    expect(deriveBillingStatus([e(true, "APPROVED"), e(true, "EXPORTED"), e(false, "DRAFT")])).toBe("APPROVED");
    expect(deriveBillingStatus([e(true, "EXPORTED")])).toBe("EXPORTED");
  });
});

describe("CSV", () => {
  it("maskiert Trennzeichen, Anführungszeichen und Zeilenumbrüche", () => {
    expect(csvCell("a;b")).toBe('"a;b"');
    expect(csvCell('Sagte "Hallo"')).toBe('"Sagte ""Hallo"""');
    expect(csvCell("Zeile 1\nZeile 2")).toBe('"Zeile 1\nZeile 2"');
    expect(csvCell(null)).toBe("");
    expect(csvCell(42)).toBe("42");
  });
  it("entschärft Formeln in Textfeldern, lässt Zahlen aber unverändert", () => {
    expect(csvCell("=SUMME(A1:A9)")).toBe("'=SUMME(A1:A9)");
    expect(csvCell("+49 211 1234")).toBe("'+49 211 1234");
    expect(csvCell("@cmd")).toBe("'@cmd");
    expect(csvCell(-5)).toBe("-5");
  });
  it("erzeugt Excel-taugliche Dateien (BOM, Semikolon, CRLF, Dezimalkomma)", () => {
    const csv = toCsv(["A", "B"], [["x", decimal(12.5)]]);
    expect(csv).toBe("﻿A;B\r\nx;12,50\r\n");
  });
});

describe("quotaPeriodRange", () => {
  const contract = { validFrom: new Date("2026-01-01T00:00:00Z"), validTo: null };
  const at = new Date("2026-11-17T10:00:00Z");
  it("liefert Monat, Quartal und Jahr als Kalendertage", () => {
    expect(quotaPeriodRange("MONTH", at, contract)).toEqual({ start: new Date("2026-11-01T00:00:00Z"), end: new Date("2026-12-01T00:00:00Z") });
    expect(quotaPeriodRange("QUARTER", at, contract)).toEqual({ start: new Date("2026-10-01T00:00:00Z"), end: new Date("2027-01-01T00:00:00Z") });
    expect(quotaPeriodRange("YEAR", at, contract)).toEqual({ start: new Date("2026-01-01T00:00:00Z"), end: new Date("2027-01-01T00:00:00Z") });
    expect(quotaPeriodRange("NONE", at, contract)).toBeNull();
  });
  it("richtet sich nach der Ortszeit, nicht nach UTC", () => {
    // 31.12. 23:30 UTC ist in Berlin bereits der 1. Januar.
    expect(quotaPeriodRange("MONTH", new Date("2026-12-31T23:30:00Z"), contract)?.start).toEqual(new Date("2027-01-01T00:00:00Z"));
  });
  it("verwendet bei Gesamtkontingenten die Vertragslaufzeit", () => {
    const range = quotaPeriodRange("TOTAL", at, { validFrom: contract.validFrom, validTo: new Date("2026-12-31T00:00:00Z") });
    expect(range).toEqual({ start: new Date("2026-01-01T00:00:00Z"), end: new Date("2027-01-01T00:00:00Z") });
  });
});
