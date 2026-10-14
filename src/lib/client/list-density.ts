"use client";

import * as React from "react";
import { LIST_DENSITY_STORAGE_KEY, NARROW_MEDIA_QUERY, readDensity, resolveDensity, writeDensity, type ListDensity } from "@/lib/ticket-list-density";

/** Benachrichtigt andere Listen im selben Fenster; Änderungen aus anderen Fenstern meldet das `storage`-Ereignis. */
const CHANGE_EVENT = "sd:list-density";

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function subscribeStored(onChange: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === LIST_DENSITY_STORAGE_KEY) onChange();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

function subscribeNarrow(onChange: () => void): () => void {
  const mql = window.matchMedia(NARROW_MEDIA_QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

/**
 * Darstellung der Ticketliste für den angemeldeten Benutzer: gespeicherte Wahl, sonst abhängig von der
 * Bildschirmbreite. Beim Server-Rendering (und bis die Benutzerdaten geladen sind) gilt die Tabelle.
 */
export function useListDensity(userId: string | null | undefined): [ListDensity, (density: ListDensity) => void] {
  const stored = React.useSyncExternalStore(
    subscribeStored,
    () => readDensity(storage(), userId),
    () => null,
  );
  const narrow = React.useSyncExternalStore(
    subscribeNarrow,
    () => window.matchMedia(NARROW_MEDIA_QUERY).matches,
    () => false,
  );
  const [fallback, setFallback] = React.useState<ListDensity | null>(null);
  const setDensity = React.useCallback(
    (density: ListDensity) => {
      // Nicht speicherbar (z. B. gesperrter Speicher): Die Wahl gilt dann bis zum Neuladen.
      if (userId && writeDensity(storage(), userId, density)) window.dispatchEvent(new Event(CHANGE_EVENT));
      else setFallback(density);
    },
    [userId],
  );
  return [resolveDensity(fallback ?? stored, narrow), setDensity];
}
