/**
 * Feiertage für die SLA-Berechnung (Verwaltung → SLA → Feiertage): gesetzliche Feiertage in Deutschland – bundesweit
 * und je Bundesland – plus eigene freie Tage. Alles wird im Code berechnet (feste Daten und von Ostern abhängige
 * Feiertage), ohne Abruf eines externen Dienstes. Reine Funktionen, vollständig testbar (holidays.test.ts).
 *
 * Nicht abgebildet (bewusst): Feiertage, die nur in Teilen eines Bundeslands gelten (Fronleichnam in Teilen Sachsens und
 * Thüringens, Mariä Himmelfahrt in Bayern, Augsburger Friedensfest) und einmalige Feiertage (z. B. 8. Mai 2025 in Berlin).
 * Solche Tage lassen sich als eigene Tage eintragen.
 */

export const GERMAN_STATES = [
  { code: "BW", name: "Baden-Württemberg" },
  { code: "BY", name: "Bayern" },
  { code: "BE", name: "Berlin" },
  { code: "BB", name: "Brandenburg" },
  { code: "HB", name: "Bremen" },
  { code: "HH", name: "Hamburg" },
  { code: "HE", name: "Hessen" },
  { code: "MV", name: "Mecklenburg-Vorpommern" },
  { code: "NI", name: "Niedersachsen" },
  { code: "NW", name: "Nordrhein-Westfalen" },
  { code: "RP", name: "Rheinland-Pfalz" },
  { code: "SL", name: "Saarland" },
  { code: "SN", name: "Sachsen" },
  { code: "ST", name: "Sachsen-Anhalt" },
  { code: "SH", name: "Schleswig-Holstein" },
  { code: "TH", name: "Thüringen" },
] as const;

export type GermanState = (typeof GERMAN_STATES)[number]["code"];
export const GERMAN_STATE_CODES = GERMAN_STATES.map((s) => s.code) as [GermanState, ...GermanState[]];

export type Holiday = {
  /** Kalendertag „JJJJ-MM-TT“. */
  date: string;
  name: string;
  /** Herkunft: gesetzlich (bundesweit bzw. im Bundesland) oder eigener Tag. */
  source: "federal" | "state" | "custom";
};

const pad = (n: number) => String(n).padStart(2, "0");

/** Kalendertag als „JJJJ-MM-TT“ (Monat 1–12). */
export function isoDay(year: number, month: number, day: number): string {
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** Tag relativ zu einem Datum (UTC-Arithmetik, damit keine Zeitzone und keine Sommerzeit hineinspielt). */
function shift(year: number, month: number, day: number, days: number): string {
  const d = new Date(Date.UTC(year, month - 1, day + days));
  return isoDay(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/**
 * Ostersonntag im gregorianischen Kalender (Algorithmus nach Meeus/Jones/Butcher, gültig für alle Jahre ab 1583).
 * Liefert Monat (3 oder 4) und Tag.
 */
export function easterSunday(year: number): { month: number; day: number } {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { month, day };
}

/** Buß- und Bettag: der Mittwoch vor dem 23. November (also zwischen 16. und 22. November). */
export function repentanceDay(year: number): string {
  const nov22 = new Date(Date.UTC(year, 10, 22));
  // getUTCDay: 0 = Sonntag … 3 = Mittwoch
  const back = (nov22.getUTCDay() - 3 + 7) % 7;
  return shift(year, 11, 22, -back);
}

/**
 * Gesetzliche Feiertage eines Jahres: bundesweit und – mit `state` – zusätzlich die des Bundeslands. Sortiert nach Datum.
 * Feiertage, die auf einen Sonntag fallen (Ostersonntag, Pfingstsonntag in Brandenburg), sind enthalten; für die SLA
 * spielen sie nur bei Richtlinien mit Sonntag als Arbeitstag eine Rolle.
 */
export function statutoryHolidays(year: number, state: GermanState | null): Holiday[] {
  const easter = easterSunday(year);
  const fromEaster = (days: number) => shift(year, easter.month, easter.day, days);
  const list: Holiday[] = [
    { date: isoDay(year, 1, 1), name: "Neujahr", source: "federal" },
    { date: fromEaster(-2), name: "Karfreitag", source: "federal" },
    { date: fromEaster(1), name: "Ostermontag", source: "federal" },
    { date: isoDay(year, 5, 1), name: "Tag der Arbeit", source: "federal" },
    { date: fromEaster(39), name: "Christi Himmelfahrt", source: "federal" },
    { date: fromEaster(50), name: "Pfingstmontag", source: "federal" },
    { date: isoDay(year, 10, 3), name: "Tag der Deutschen Einheit", source: "federal" },
    { date: isoDay(year, 12, 25), name: "1. Weihnachtstag", source: "federal" },
    { date: isoDay(year, 12, 26), name: "2. Weihnachtstag", source: "federal" },
  ];
  if (state) {
    const add = (states: readonly GermanState[], date: string, name: string, fromYear = 0) => {
      if (states.includes(state) && year >= fromYear) list.push({ date, name, source: "state" });
    };
    add(["BW", "BY", "ST"], isoDay(year, 1, 6), "Heilige Drei Könige");
    add(["BE"], isoDay(year, 3, 8), "Internationaler Frauentag", 2019);
    add(["MV"], isoDay(year, 3, 8), "Internationaler Frauentag", 2023);
    add(["BB"], fromEaster(0), "Ostersonntag");
    add(["BB"], fromEaster(49), "Pfingstsonntag");
    add(["BW", "BY", "HE", "NW", "RP", "SL"], fromEaster(60), "Fronleichnam");
    add(["SL"], isoDay(year, 8, 15), "Mariä Himmelfahrt");
    add(["TH"], isoDay(year, 9, 20), "Weltkindertag", 2019);
    add(["BB", "MV", "SN", "ST", "TH"], isoDay(year, 10, 31), "Reformationstag");
    add(["HB", "HH", "NI", "SH"], isoDay(year, 10, 31), "Reformationstag", 2018);
    add(["BW", "BY", "NW", "RP", "SL"], isoDay(year, 11, 1), "Allerheiligen");
    add(["SN"], repentanceDay(year), "Buß- und Bettag");
  }
  return list.sort((a, b) => a.date.localeCompare(b.date));
}

/** Eigener freier Tag: ganztägig; `recurring` gilt jedes Jahr am selben Tag und Monat. */
export type CustomHolidayLike = { date: string; name: string; recurring: boolean };

export type HolidayConfig = {
  statutoryEnabled: boolean;
  state: GermanState | null;
  custom: CustomHolidayLike[];
};

/** Kalender für die SLA-Berechnung; Feiertage je Jahr werden bei Bedarf berechnet und zwischengespeichert. */
export type HolidayCalendar = {
  /** Ist der Kalendertag „JJJJ-MM-TT“ ein Feiertag? */
  isHoliday: (day: string) => boolean;
  /** Alle Feiertage eines Jahres (gesetzliche und eigene), nach Datum sortiert; ein Tag erscheint nur einmal. */
  holidaysIn: (year: number) => Holiday[];
};

export function buildHolidayCalendar(config: HolidayConfig): HolidayCalendar {
  const cache = new Map<number, { list: Holiday[]; days: Set<string> }>();
  const forYear = (year: number) => {
    let entry = cache.get(year);
    if (!entry) {
      const list: Holiday[] = config.statutoryEnabled ? statutoryHolidays(year, config.state) : [];
      for (const c of config.custom) {
        const date = c.recurring ? `${year}${c.date.slice(4)}` : c.date;
        // 29. Februar als jährlicher Tag: nur in Schaltjahren.
        if (c.recurring && date.endsWith("-02-29") && !(year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0))) continue;
        if (date.startsWith(`${year}-`) && !list.some((h) => h.date === date)) list.push({ date, name: c.name, source: "custom" });
      }
      list.sort((a, b) => a.date.localeCompare(b.date));
      entry = { list, days: new Set(list.map((h) => h.date)) };
      cache.set(year, entry);
    }
    return entry;
  };
  return {
    isHoliday: (day) => forYear(Number(day.slice(0, 4))).days.has(day),
    holidaysIn: (year) => forYear(year).list,
  };
}

/** Kalender ohne Feiertage (z. B. für Richtlinien mit durchgehender Geschäftszeit). */
export const NO_HOLIDAYS: HolidayCalendar = { isHoliday: () => false, holidaysIn: () => [] };
