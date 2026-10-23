/**
 * Vorschläge für „Senden um …“ (Später senden) in Ortszeit des Browsers: morgen 8:00 und Montag 8:00. Liegt „morgen“
 * auf einem Montag, entfällt der doppelte Vorschlag. Reine Funktion – getestet in schedule-presets.test.ts.
 */
export type SchedulePreset = { key: "tomorrow" | "monday"; label: string; at: Date };

export function schedulePresets(now: Date = new Date()): SchedulePreset[] {
  const at8 = (daysAhead: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysAhead, 8, 0, 0, 0);
  const tomorrow = at8(1);
  // Nächster Montag (heute Montag: in einer Woche).
  const daysToMonday = ((8 - now.getDay()) % 7) || 7;
  const monday = at8(daysToMonday);
  const presets: SchedulePreset[] = [{ key: "tomorrow", label: "Morgen, 8:00", at: tomorrow }];
  if (monday.getTime() !== tomorrow.getTime()) presets.push({ key: "monday", label: "Montag, 8:00", at: monday });
  return presets;
}

/** Wert für `<input type="datetime-local">` (Ortszeit, Minuten). */
export function toLocalInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Lesbarer Zeitpunkt: „Mo., 27.10., 08:00“. */
export function formatSendAt(value: Date | string): string {
  return new Intl.DateTimeFormat("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}
