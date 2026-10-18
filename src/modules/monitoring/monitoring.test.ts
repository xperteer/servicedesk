import { describe, expect, it } from "vitest";
import { cleanAgentText, createCheckSchema, createMaintenanceSchema, describeTarget, isValidHost, parseCheckParams, resultsSchema, updateCheckSchema } from "./schemas";
import {
  acceptableResultTime,
  applyResult,
  availabilityPercent,
  formatOutage,
  inMaintenance,
  isAgentOffline,
  isCheckStale,
  organizationHealth,
  planIncident,
  type CheckStateSnapshot,
} from "./state";
import { agentTokenMatches, bearerToken, enrollmentCodeHash, newAgentToken, newEnrollmentCode, normalizeEnrollmentCode, parseAgentToken, sha256Hex } from "./tokens";

const t0 = new Date("2026-10-18T10:00:00Z");
const at = (seconds: number) => new Date(t0.getTime() + seconds * 1000);
const fresh: CheckStateSnapshot = { state: "UNKNOWN", stateSince: t0, consecutiveFailures: 0, lastResultAt: null };

describe("Zustandsautomat", () => {
  it("wechselt erst nach N Fehlschlägen in Folge auf DOWN", () => {
    let s = applyResult(fresh, { at: at(60), status: "OK" }, 3);
    expect(s).toMatchObject({ state: "UP", consecutiveFailures: 0, stateSince: at(60) });
    s = applyResult(s, { at: at(120), status: "FAIL" }, 3);
    s = applyResult(s, { at: at(180), status: "FAIL" }, 3);
    expect(s).toMatchObject({ state: "UP", consecutiveFailures: 2, stateSince: at(60) });
    s = applyResult(s, { at: at(240), status: "FAIL" }, 3);
    expect(s).toMatchObject({ state: "DOWN", consecutiveFailures: 3, stateSince: at(240) });
    s = applyResult(s, { at: at(300), status: "FAIL" }, 3);
    expect(s.stateSince).toEqual(at(240));
    s = applyResult(s, { at: at(360), status: "OK" }, 3);
    expect(s).toMatchObject({ state: "UP", consecutiveFailures: 0, stateSince: at(360) });
  });

  it("setzt den Fehlerzähler durch ein gutes Ergebnis zurück (kurze Aussetzer lösen nichts aus)", () => {
    let s = applyResult(fresh, { at: at(1), status: "FAIL" }, 2);
    s = applyResult(s, { at: at(2), status: "OK" }, 2);
    s = applyResult(s, { at: at(3), status: "FAIL" }, 2);
    expect(s).toMatchObject({ state: "UP", consecutiveFailures: 1 });
  });

  it("Schwelle 1 meldet sofort; ältere Ergebnisse ändern nichts", () => {
    const down = applyResult(fresh, { at: at(10), status: "FAIL" }, 1);
    expect(down.state).toBe("DOWN");
    expect(applyResult(down, { at: at(5), status: "OK" }, 1)).toBe(down);
  });

  it("UNKNOWN: unbekannt – eine gestörte Prüfung bleibt gestört", () => {
    const up = applyResult(fresh, { at: at(1), status: "OK" }, 3);
    expect(applyResult(up, { at: at(2), status: "UNKNOWN" }, 3).state).toBe("UNKNOWN");
    const down = applyResult(fresh, { at: at(1), status: "FAIL" }, 1);
    expect(applyResult(down, { at: at(2), status: "UNKNOWN" }, 1)).toMatchObject({ state: "DOWN", consecutiveFailures: 1 });
  });

  it("PAUSED bleibt PAUSED; nur der Zeitpunkt des letzten Ergebnisses wandert", () => {
    const paused: CheckStateSnapshot = { ...fresh, state: "PAUSED" };
    expect(applyResult(paused, { at: at(1), status: "FAIL" }, 1)).toMatchObject({ state: "PAUSED", lastResultAt: at(1) });
  });

  it("Agent offline nach 3 Herzschlägen ohne Lebenszeichen; nie gemeldet heißt nicht offline", () => {
    expect(isAgentOffline(null, at(10_000))).toBe(false);
    expect(isAgentOffline(t0, at(180))).toBe(false);
    expect(isAgentOffline(t0, at(181))).toBe(true);
  });

  it("Prüfung ohne aktuelles Ergebnis: nach 3 Intervallen (mindestens 3 Minuten)", () => {
    expect(isCheckStale(null, 60, at(1_000))).toBe(false);
    expect(isCheckStale(t0, 30, at(170))).toBe(false);
    expect(isCheckStale(t0, 300, at(899))).toBe(false);
    expect(isCheckStale(t0, 300, at(901))).toBe(true);
  });

  it("Wartungsfenster: Kunde gesamt oder einzelne Prüfung, Ende exklusiv", () => {
    const windows = [
      { organizationId: "o1", checkId: null, startsAt: at(0), endsAt: at(600) },
      { organizationId: "o2", checkId: "c2", startsAt: at(0), endsAt: at(600) },
    ];
    expect(inMaintenance(windows, { organizationId: "o1", checkId: "c1" }, at(300))).toBe(true);
    expect(inMaintenance(windows, { organizationId: "o1", checkId: null }, at(300))).toBe(true);
    expect(inMaintenance(windows, { organizationId: "o1", checkId: "c1" }, at(600))).toBe(false);
    expect(inMaintenance(windows, { organizationId: "o2", checkId: "c2" }, at(1))).toBe(true);
    expect(inMaintenance(windows, { organizationId: "o2", checkId: "c3" }, at(1))).toBe(false);
    // „Agent offline“ zählt nur Fenster des ganzen Kunden.
    expect(inMaintenance(windows, { organizationId: "o2", checkId: null }, at(1))).toBe(false);
    expect(inMaintenance(windows, { organizationId: "o3", checkId: null }, at(1))).toBe(false);
  });

  it("plant Ausfälle: öffnen, benachrichtigen, schließen – im Wartungsfenster ohne Benachrichtigung", () => {
    expect(planIncident({ failing: true, resolved: false, open: null, maintenance: false })).toEqual(["open", "notify"]);
    expect(planIncident({ failing: true, resolved: false, open: null, maintenance: true })).toEqual(["open"]);
    expect(planIncident({ failing: true, resolved: false, open: { notified: false }, maintenance: true })).toEqual([]);
    expect(planIncident({ failing: true, resolved: false, open: { notified: false }, maintenance: false })).toEqual(["notify"]);
    expect(planIncident({ failing: true, resolved: false, open: { notified: true }, maintenance: false })).toEqual([]);
    expect(planIncident({ failing: false, resolved: true, open: { notified: true }, maintenance: false })).toEqual(["close"]);
    expect(planIncident({ failing: false, resolved: true, open: { notified: false }, maintenance: true })).toEqual(["close"]);
    // UNKNOWN: weder neu öffnen noch schließen.
    expect(planIncident({ failing: false, resolved: false, open: { notified: true }, maintenance: false })).toEqual([]);
    expect(planIncident({ failing: false, resolved: false, open: null, maintenance: false })).toEqual([]);
  });

  it("formatiert Ausfalldauern und Verfügbarkeit", () => {
    expect(formatOutage(45_000)).toBe("45 Sek.");
    expect(formatOutage(14 * 60_000)).toBe("14 Min.");
    expect(formatOutage(125 * 60_000)).toBe("2 Std. 5 Min.");
    expect(formatOutage(3 * 86_400_000 + 4 * 3_600_000)).toBe("3 Tage 4 Std.");
    expect(availabilityPercent([])).toBeNull();
    expect(availabilityPercent([{ okCount: 0, failCount: 0 }])).toBeNull();
    expect(availabilityPercent([{ okCount: 1438, failCount: 2 }])).toBe(99.86);
    expect(availabilityPercent([{ okCount: 1, failCount: 1 }, { okCount: 2, failCount: 0 }])).toBe(75);
  });

  it("Gesamtzustand eines Kunden", () => {
    expect(organizationHealth(["UP", "UP"], 0)).toBe("ok");
    expect(organizationHealth(["UP", "DOWN"], 0)).toBe("down");
    expect(organizationHealth(["UP"], 1)).toBe("down");
    expect(organizationHealth(["UP", "UNKNOWN", "PAUSED"], 0)).toBe("unknown");
    expect(organizationHealth(["PAUSED"], 0)).toBe("paused");
    expect(organizationHealth([], 0)).toBe("empty");
  });

  it("Annahmefenster für Zeitstempel des Agenten", () => {
    expect(acceptableResultTime(at(-6 * 86_400), t0)).toBe(true);
    expect(acceptableResultTime(at(-8 * 86_400), t0)).toBe(false);
    expect(acceptableResultTime(at(4 * 60), t0)).toBe(true);
    expect(acceptableResultTime(at(6 * 60), t0)).toBe(false);
    expect(acceptableResultTime(new Date("x"), t0)).toBe(false);
  });
});

describe("Parameter je Prüfart", () => {
  it("TCP: Rechner und Port, Vorgabe für die Zeitgrenze", () => {
    expect(parseCheckParams("TCP", { host: "sql01.kunde.local", port: "1433" })).toEqual({ host: "sql01.kunde.local", port: 1433, timeoutMs: 5000 });
    expect(() => parseCheckParams("TCP", { host: "sql01", port: 0 })).toThrow();
    expect(() => parseCheckParams("TCP", { host: "sql 01; rm -rf /", port: 1433 })).toThrow();
    expect(() => parseCheckParams("TCP", { host: "sql01", port: 1433, command: "x" })).toThrow();
  });

  it("HTTP: nur http/https ohne Zugangsdaten; interne Namen erlaubt", () => {
    expect(parseCheckParams("HTTP", { url: "https://b1server:50000/b1s/v1/", certWarnDays: 14 })).toMatchObject({ expectStatus: 200, certWarnDays: 14, timeoutMs: 10000 });
    expect(parseCheckParams("HTTP", { url: "http://10.0.0.5/", contains: "" }).contains).toBeUndefined();
    for (const url of ["file:///etc/passwd", "ftp://x/", "https://user:pw@host/", "javascript:alert(1)", "keine url"]) {
      expect(() => parseCheckParams("HTTP", { url })).toThrow();
    }
  });

  it("Windows-Dienst, Ping, Plattenplatz", () => {
    expect(parseCheckParams("WINDOWS_SERVICE", { name: "MSSQLSERVER" })).toEqual({ name: "MSSQLSERVER" });
    expect(parseCheckParams("WINDOWS_SERVICE", { name: "MSSQL$B1" })).toEqual({ name: "MSSQL$B1" });
    expect(() => parseCheckParams("WINDOWS_SERVICE", { name: 'a" & calc' })).toThrow();
    expect(() => parseCheckParams("WINDOWS_SERVICE", { name: "C:\\Windows\\cmd.exe" })).toThrow();
    expect(parseCheckParams("PING", { host: "192.168.1.10" })).toEqual({ host: "192.168.1.10", timeoutMs: 3000 });
    expect(parseCheckParams("PING", { host: "fe80::1" }).host).toBe("fe80::1");
    expect(parseCheckParams("DISK", { path: "C:\\" })).toEqual({ path: "C:\\", minFreePercent: 10 });
    expect(parseCheckParams("DISK", { path: "/var/lib", minFreePercent: 15 }).minFreePercent).toBe(15);
    expect(() => parseCheckParams("DISK", { path: "relativ" })).toThrow();
    expect(() => parseCheckParams("DISK", { path: "/", minFreePercent: 100 })).toThrow();
  });

  it("Fehlerpfade beginnen mit params; unbekannte Prüfarten werden abgelehnt", () => {
    const res = createCheckSchema.safeParse({ agentId: "a1", name: "SQL", type: "TCP", params: { host: "", port: 1433 } });
    expect(res.success).toBe(false);
    expect(res.error!.issues[0]!.path).toEqual(["params", "host"]);
    expect(createCheckSchema.safeParse({ agentId: "a1", name: "Befehl", type: "COMMAND", params: { command: "whoami" } }).success).toBe(false);
    expect(updateCheckSchema.safeParse({ type: "TCP" }).success).toBe(false);
    expect(updateCheckSchema.safeParse({ name: "Neu" }).success).toBe(true);
  });

  it("Hostnamen und Kurzbeschreibung", () => {
    expect(isValidHost("sap-b1.kunde.local")).toBe(true);
    expect(isValidHost("sql_01")).toBe(true);
    expect(isValidHost("-x")).toBe(false);
    expect(isValidHost("a/b")).toBe(false);
    expect(describeTarget("TCP", { host: "sql01", port: 1433 })).toBe("sql01:1433");
    expect(describeTarget("DISK", { path: "C:\\", minFreePercent: 10 })).toBe("C:\\ ≥ 10 % frei");
    expect(describeTarget("WINDOWS_SERVICE", { name: "MSSQLSERVER" })).toBe("Dienst MSSQLSERVER");
  });

  it("Wartungsfenster: Ende nach Beginn, höchstens 31 Tage", () => {
    const base = { organizationId: "o1", startsAt: "2026-10-18T10:00:00Z" };
    expect(createMaintenanceSchema.safeParse({ ...base, endsAt: "2026-10-18T12:00:00Z" }).success).toBe(true);
    expect(createMaintenanceSchema.safeParse({ ...base, endsAt: "2026-10-18T09:00:00Z" }).success).toBe(false);
    expect(createMaintenanceSchema.safeParse({ ...base, endsAt: "2026-12-18T09:00:00Z" }).success).toBe(false);
  });

  it("Meldungen des Agenten: Steuerzeichen entfernt, gekürzt", () => {
    expect(cleanAgentText("a\u0000b\u001b[31m\nc   d", 100)).toBe("a b [31m c d");
    expect(cleanAgentText("x".repeat(1000), 10)).toHaveLength(10);
    const parsed = resultsSchema.parse({ results: [{ checkId: "c1", at: "2026-10-18T10:00:00Z", status: "FAIL", message: "y".repeat(5000) }] });
    expect(parsed.results[0]!.message).toHaveLength(500);
  });
});

describe("Schlüssel und Einrichtungscodes", () => {
  it("Schlüssel: Format, Zerlegung, Vergleich nur über den Hash", () => {
    const token = newAgentToken("cmabc1234567890abcdefghij");
    expect(parseAgentToken(token)).toEqual({ agentId: "cmabc1234567890abcdefghij" });
    expect(parseAgentToken("sda1.x.y")).toBeNull();
    expect(parseAgentToken(`${token}x`)).toBeNull();
    const hash = sha256Hex(token);
    expect(agentTokenMatches(token, hash)).toBe(true);
    expect(agentTokenMatches(`${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`, hash)).toBe(false);
    expect(agentTokenMatches(token, null)).toBe(false);
    expect(agentTokenMatches(token, "kein-hash")).toBe(false);
    expect(newAgentToken("cmabc1234567890abcdefghij")).not.toBe(token);
  });

  it("Bearer-Kopfzeile", () => {
    expect(bearerToken("Bearer abc")).toBe("abc");
    expect(bearerToken("bearer   abc ")).toBe("abc");
    expect(bearerToken("Basic abc")).toBeNull();
    expect(bearerToken(null)).toBeNull();
    expect(bearerToken("Bearer a b")).toBeNull();
  });

  it("Einrichtungscode: 12 Zeichen ohne Verwechslungsgefahr, tolerante Eingabe", () => {
    const codes = new Set(Array.from({ length: 200 }, () => newEnrollmentCode()));
    expect(codes.size).toBe(200);
    for (const code of codes) expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(normalizeEnrollmentCode("k7qm 2xpa 9dht")).toBe("K7QM-2XPA-9DHT");
    expect(normalizeEnrollmentCode("K7QM-2XPA-9DH0")).toBeNull();
    expect(normalizeEnrollmentCode("K7QM-2XPA")).toBeNull();
    expect(enrollmentCodeHash("k7qm2xpa9dht")).toBe(enrollmentCodeHash("K7QM-2XPA-9DHT"));
    expect(enrollmentCodeHash("x")).toBeNull();
  });
});
