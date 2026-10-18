import type { MonitorResultStatus, MonitorState } from "@/generated/prisma/enums";

/**
 * Zustandsautomat des Monitorings – reine Funktionen ohne Datenbank, damit jede Regel für sich testbar ist.
 *
 *   Ergebnis OK ────────────────────────────────► UP        (Fehlerzähler 0)
 *   Ergebnis FAIL, Fehler in Folge < Schwelle ──► unverändert (ein kurzer Aussetzer löst keinen Alarm aus)
 *   Ergebnis FAIL, Fehler in Folge ≥ Schwelle ──► DOWN
 *   Ergebnis UNKNOWN (Prüfung beim Agenten nicht ausführbar) ──► UNKNOWN; eine gestörte Prüfung bleibt DOWN
 *   Prüfung oder Agent ausgeschaltet ───────────► PAUSED (Ergebnisse werden gespeichert, ändern den Zustand nicht)
 *   kein Lebenszeichen des Agenten seit 3 × 60 s ► Agent offline, seine Prüfungen UNKNOWN
 */

/** Der Agent meldet sich mindestens so oft (auch ohne fällige Prüfung). */
export const HEARTBEAT_SECONDS = 60;
/** Ohne Lebenszeichen seit so vielen Herzschlägen gilt der Agent als offline. */
export const OFFLINE_AFTER_HEARTBEATS = 3;
/** Eine Prüfung ohne Ergebnis seit so vielen Intervallen (bei erreichbarem Agenten) gilt als „unbekannt“. */
export const STALE_AFTER_INTERVALS = 3;
/** Ergebnisse werden so lange einzeln aufbewahrt; die Tagesverfügbarkeit bleibt. */
export const RESULT_RETENTION_DAYS = 30;
/** Annahmefenster für Zeitstempel des Agenten (gepufferte Ergebnisse nach einem Ausfall, leicht vorgehende Uhren). */
export const RESULT_MAX_AGE_MS = 7 * 86_400_000;
export const RESULT_MAX_FUTURE_MS = 5 * 60_000;

export type CheckStateSnapshot = {
  state: MonitorState;
  stateSince: Date;
  consecutiveFailures: number;
  lastResultAt: Date | null;
};

export type ResultForState = { at: Date; status: MonitorResultStatus };

/** Wendet ein Ergebnis auf den Zustand einer Prüfung an. Ältere Ergebnisse als das letzte ändern den Zustand nicht. */
export function applyResult(check: CheckStateSnapshot, result: ResultForState, threshold: number): CheckStateSnapshot {
  if (check.lastResultAt && result.at.getTime() < check.lastResultAt.getTime()) return check;
  const lastResultAt = result.at;
  if (check.state === "PAUSED") return { ...check, lastResultAt };
  const move = (state: MonitorState, consecutiveFailures: number): CheckStateSnapshot => ({
    state,
    stateSince: state === check.state ? check.stateSince : result.at,
    consecutiveFailures,
    lastResultAt,
  });
  switch (result.status) {
    case "OK":
      return move("UP", 0);
    case "FAIL": {
      const failures = check.consecutiveFailures + 1;
      return move(failures >= Math.max(1, threshold) ? "DOWN" : check.state, failures);
    }
    case "UNKNOWN":
      // Wer nicht prüfen kann, weiß nicht, ob die Störung behoben ist.
      return move(check.state === "DOWN" ? "DOWN" : "UNKNOWN", check.state === "DOWN" ? check.consecutiveFailures : 0);
  }
}

/** Agent offline: Er hat sich schon einmal gemeldet, seitdem aber 3 Herzschläge lang nicht mehr. */
export function isAgentOffline(lastSeenAt: Date | null, now: Date): boolean {
  if (!lastSeenAt) return false;
  return now.getTime() - lastSeenAt.getTime() > OFFLINE_AFTER_HEARTBEATS * HEARTBEAT_SECONDS * 1000;
}

/** Prüfung ohne aktuelles Ergebnis (der Agent meldet sich, führt sie aber nicht aus). */
export function isCheckStale(lastResultAt: Date | null, intervalSeconds: number, now: Date): boolean {
  if (!lastResultAt) return false;
  const allowed = STALE_AFTER_INTERVALS * Math.max(intervalSeconds, HEARTBEAT_SECONDS) * 1000;
  return now.getTime() - lastResultAt.getTime() > allowed;
}

export type MaintenanceWindow = { organizationId: string; checkId: string | null; startsAt: Date; endsAt: Date };

/**
 * Liegt jetzt ein Wartungsfenster? Fenster ohne Prüfung gelten für den ganzen Kunden (alle Prüfungen und Agenten),
 * Fenster mit Prüfung nur für diese. Für „Agent offline“ zählen nur Fenster des ganzen Kunden.
 */
export function inMaintenance(windows: readonly MaintenanceWindow[], target: { organizationId: string; checkId: string | null }, now: Date): boolean {
  const t = now.getTime();
  return windows.some(
    (w) => w.organizationId === target.organizationId && (w.checkId === null || (target.checkId !== null && w.checkId === target.checkId)) && w.startsAt.getTime() <= t && t < w.endsAt.getTime(),
  );
}

export type IncidentStep = "open" | "notify" | "close";

/**
 * Was mit dem Ausfall einer Prüfung bzw. eines Agenten geschehen soll.
 *  - `failing`: gestört (Prüfung DOWN bzw. Agent offline)
 *  - `resolved`: eindeutig wieder in Ordnung oder bewusst ausgeschaltet (UP, PAUSED, Agent meldet sich wieder)
 *  - weder noch (UNKNOWN): ein offener Ausfall bleibt offen, ein neuer entsteht nicht.
 * Im Wartungsfenster wird der Ausfall erfasst, aber weder Ticket noch Benachrichtigung erzeugt; dauert er über das
 * Fenster hinaus an, folgen beide beim nächsten Lauf.
 */
export function planIncident(input: { failing: boolean; resolved: boolean; open: { notified: boolean } | null; maintenance: boolean }): IncidentStep[] {
  if (!input.open) {
    if (!input.failing) return [];
    return input.maintenance ? ["open"] : ["open", "notify"];
  }
  if (input.resolved) return ["close"];
  if (input.failing && !input.open.notified && !input.maintenance) return ["notify"];
  return [];
}

/** Dauer für Vermerke und Benachrichtigungen: „45 Sek.“, „14 Min.“, „2 Std. 5 Min.“, „3 Tage 4 Std.“ */
export function formatOutage(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} Sek.`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} Min.`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} Std.${minutes % 60 ? ` ${minutes % 60} Min.` : ""}`;
  const days = Math.floor(hours / 24);
  return `${days} Tage${hours % 24 ? ` ${hours % 24} Std.` : ""}`;
}

/** Verfügbarkeit in Prozent (OK / (OK + Fehler)); unbekannte Ergebnisse zählen nicht. `null` ohne Messwerte. */
export function availabilityPercent(rows: readonly { okCount: number; failCount: number }[]): number | null {
  let ok = 0;
  let fail = 0;
  for (const row of rows) {
    ok += row.okCount;
    fail += row.failCount;
  }
  if (ok + fail === 0) return null;
  return Math.round((ok / (ok + fail)) * 10_000) / 100;
}

/** Kalendertag (UTC) eines Ergebnisses für die Tagesverfügbarkeit. */
export function utcDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/** Zeitstempel des Agenten im Annahmefenster? */
export function acceptableResultTime(at: Date, now: Date): boolean {
  const t = at.getTime();
  return Number.isFinite(t) && t >= now.getTime() - RESULT_MAX_AGE_MS && t <= now.getTime() + RESULT_MAX_FUTURE_MS;
}

/** Gesamtzustand eines Kunden für die Kachel der Übersicht. */
export type OrganizationHealth = "down" | "unknown" | "ok" | "paused" | "empty";

export function organizationHealth(states: readonly MonitorState[], agentsOffline: number): OrganizationHealth {
  if (agentsOffline > 0 || states.includes("DOWN")) return "down";
  const active = states.filter((s) => s !== "PAUSED");
  if (states.length === 0) return "empty";
  if (active.length === 0) return "paused";
  if (active.includes("UNKNOWN")) return "unknown";
  return "ok";
}
