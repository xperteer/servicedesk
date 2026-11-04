/**
 * Darstellung der Ticketliste: klassische Tabelle oder zweizeilige Zeilen.
 *
 * Die Wahl gilt je Benutzer und Browser (lokaler Speicher; der Server kennt keine Benutzereinstellungen).
 * Ohne eigene Wahl zeigt die Liste auf breiten Bildschirmen die Tabelle und auf schmalen die zweizeilige
 * Darstellung – dort fehlen der Tabelle ohnehin die meisten Spalten.
 */

export type ListDensity = "table" | "twoLine" | "threeLine";

export const LIST_DENSITIES: readonly ListDensity[] = ["table", "twoLine", "threeLine"];

/** Schlüssel im lokalen Speicher: `{ [userId]: ListDensity }`. */
export const LIST_DENSITY_STORAGE_KEY = "sd-ticket-list-density-v1";

/** Bis zu dieser Breite (Tailwind `md`) gilt der Bildschirm als schmal. */
export const NARROW_MEDIA_QUERY = "(max-width: 767.98px)";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

const isDensity = (value: unknown): value is ListDensity => value === "table" || value === "twoLine" || value === "threeLine";

/** Liest die gespeicherten Einstellungen; Unlesbares (fremde Inhalte, alte Formate) zählt als „nichts gespeichert“. */
export function parseDensityStore(raw: string | null): Record<string, ListDensity> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, v]) => isDensity(v))) as Record<string, ListDensity>;
  } catch {
    return {};
  }
}

/** Gespeicherte Wahl des Benutzers oder `null`. Ein gesperrter Speicher (privater Modus, Richtlinien) ist kein Fehler. */
export function readDensity(storage: StorageLike | null | undefined, userId: string | null | undefined): ListDensity | null {
  if (!storage || !userId) return null;
  try {
    return parseDensityStore(storage.getItem(LIST_DENSITY_STORAGE_KEY))[userId] ?? null;
  } catch {
    return null;
  }
}

/** Speichert die Wahl des Benutzers; liefert `false`, wenn der Speicher nicht beschreibbar ist. */
export function writeDensity(storage: StorageLike | null | undefined, userId: string, density: ListDensity): boolean {
  if (!storage) return false;
  try {
    const store = parseDensityStore(storage.getItem(LIST_DENSITY_STORAGE_KEY));
    store[userId] = density;
    storage.setItem(LIST_DENSITY_STORAGE_KEY, JSON.stringify(store));
    return true;
  } catch {
    return false;
  }
}

/** Angezeigte Darstellung: die eigene Wahl, sonst je nach Bildschirmbreite. */
export function resolveDensity(stored: ListDensity | null, narrow: boolean): ListDensity {
  return stored ?? (narrow ? "twoLine" : "table");
}

/**
 * Unbeantwortete Kundennachricht: Der Kunde hat nach der letzten öffentlichen Antwort geschrieben
 * (oder es gibt noch gar keine). Geschlossene und gelöschte Tickets zählen nicht.
 */
export function hasUnansweredCustomerMessage(t: {
  status: string;
  lastCustomerMessageAt: Date | string | null;
  lastAgentReplyAt: Date | string | null;
  deletedAt?: Date | string | null;
}): boolean {
  if (!t.lastCustomerMessageAt || t.status === "CLOSED" || t.deletedAt) return false;
  if (!t.lastAgentReplyAt) return true;
  return new Date(t.lastCustomerMessageAt).getTime() > new Date(t.lastAgentReplyAt).getTime();
}
