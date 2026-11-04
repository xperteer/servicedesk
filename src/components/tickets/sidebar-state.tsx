"use client";

import { ChevronDown } from "lucide-react";
import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Rechte Spalte im Ticket: einzelne Abschnitte ein- und ausklappen und die Breite ziehen. Beides merkt sich der Browser
 * (localStorage) – pro Gerät, nicht pro Benutzer. Ohne Speicher (privates Fenster, gesperrte Website-Daten) gilt die
 * Vorgabe: alles offen, Breite 21 rem.
 */

const PREFIX = "sd.ticket-sidebar.";
export const SIDEBAR_WIDTH_KEY = `${PREFIX}width`;
export const SIDEBAR_DEFAULT_WIDTH = 336;
export const SIDEBAR_MIN_WIDTH = 280;
export const SIDEBAR_MAX_WIDTH = 560;
const KEY_STEP = 16;

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

const clampWidth = (w: number) =>
  Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(w)));

/** Benachrichtigt andere Abschnitte im selben Fenster; Änderungen aus anderen Fenstern meldet das `storage`-Ereignis. */
const CHANGE_EVENT = "sd:ticket-sidebar";

function subscribe(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

function store(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* Nicht speicherbar: die Einstellung gilt dann nur für diese Ansicht. */
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/** Offen oder zugeklappt für einen Abschnitt. Vorgabe beim Server-Rendering und ohne Speicher: offen. */
export function useSidebarOpen(
  section: string,
): [boolean, (next: boolean) => void] {
  const key = `${PREFIX}${section}`;
  const open = React.useSyncExternalStore(
    subscribe,
    () => readStorage(key) !== "closed",
    () => true,
  );
  const setOpen = React.useCallback(
    (next: boolean) => store(key, next ? "open" : "closed"),
    [key],
  );
  return [open, setOpen];
}

/** Ja/Nein im Browser, z. B. „KI-Analyse ausgeblendet“ je Benutzer (Schlüssel enthält die Benutzer-ID). */
export function useStoredFlag(key: string, fallback: boolean): [boolean, (value: boolean) => void] {
  const value = React.useSyncExternalStore(
    subscribe,
    () => {
      const raw = readStorage(key);
      return raw === null ? fallback : raw === "1";
    },
    () => fallback,
  );
  const set = React.useCallback((next: boolean) => store(key, next ? "1" : "0"), [key]);
  return [value, set];
}

/** Breite der rechten Spalte in Pixeln (nur ab Bildschirmbreite xl sichtbar; darunter liegt sie über dem Inhalt). */
export function useSidebarWidth(): [number, (w: number) => void] {
  const width = React.useSyncExternalStore(
    subscribe,
    () => {
      const stored = Number(readStorage(SIDEBAR_WIDTH_KEY));
      return stored > 0 ? clampWidth(stored) : SIDEBAR_DEFAULT_WIDTH;
    },
    () => SIDEBAR_DEFAULT_WIDTH,
  );
  const setWidth = React.useCallback(
    (w: number) => store(SIDEBAR_WIDTH_KEY, String(clampWidth(w))),
    [],
  );
  return [width, setWidth];
}

/** Schalter am Ende der Abschnittsüberschrift. Der Abschnitt bleibt gemountet – nur ausgeblendet. */
export function PanelToggle({
  open,
  onToggle,
  controls,
  label,
}: {
  open: boolean;
  onToggle: () => void;
  controls: string;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-controls={controls}
      aria-label={`${label} ${open ? "einklappen" : "ausklappen"}`}
      className="flex size-6 shrink-0 items-center justify-center rounded text-ink-3 hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
    >
      <ChevronDown
        className={cn("size-4 transition-transform", !open && "-rotate-90")}
        aria-hidden
      />
    </button>
  );
}

/** Trenner zwischen Verlauf und rechter Spalte: mit der Maus oder den Pfeiltasten ziehen, Doppelklick setzt zurück. */
export function SidebarResizer({
  width,
  onChange,
}: {
  width: number;
  onChange: (w: number) => void;
}) {
  const drag = React.useRef<{ x: number; width: number } | null>(null);
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Breite der rechten Spalte ändern"
      aria-valuemin={SIDEBAR_MIN_WIDTH}
      aria-valuemax={SIDEBAR_MAX_WIDTH}
      aria-valuenow={width}
      tabIndex={0}
      title="Ziehen, um die Breite zu ändern · Doppelklick: zurücksetzen"
      className="hidden w-1.5 shrink-0 cursor-col-resize touch-none bg-transparent hover:bg-accent/25 focus-visible:bg-accent/40 focus-visible:outline-none xl:block"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, width };
      }}
      onPointerMove={(e) => {
        if (drag.current)
          onChange(drag.current.width + (drag.current.x - e.clientX));
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
      onDoubleClick={() => onChange(SIDEBAR_DEFAULT_WIDTH)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") onChange(width + KEY_STEP);
        else if (e.key === "ArrowRight") onChange(width - KEY_STEP);
        else if (e.key === "Home") onChange(SIDEBAR_MAX_WIDTH);
        else if (e.key === "End") onChange(SIDEBAR_MIN_WIDTH);
        else return;
        e.preventDefault();
      }}
    />
  );
}
