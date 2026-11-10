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

/** Linke Spalte (Eigenschaften): eigene Breite, ebenfalls ziehbar. */
export type SidebarSide = "left" | "right";
const LIMITS: Record<SidebarSide, { key: string; def: number; min: number; max: number }> = {
  right: { key: SIDEBAR_WIDTH_KEY, def: SIDEBAR_DEFAULT_WIDTH, min: SIDEBAR_MIN_WIDTH, max: SIDEBAR_MAX_WIDTH },
  left: { key: `${PREFIX}left-width`, def: 304, min: 240, max: 480 },
};

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}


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
export function useSidebarWidth(side: SidebarSide = "right"): [number, (w: number) => void] {
  const l = LIMITS[side];
  const clamp = React.useCallback((w: number) => Math.min(l.max, Math.max(l.min, Math.round(w))), [l]);
  const width = React.useSyncExternalStore(
    subscribe,
    () => {
      const stored = Number(readStorage(l.key));
      return stored > 0 ? clamp(stored) : l.def;
    },
    () => l.def,
  );
  const setWidth = React.useCallback((w: number) => store(l.key, String(clamp(w))), [l, clamp]);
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
  side = "right",
}: {
  width: number;
  onChange: (w: number) => void;
  side?: SidebarSide;
}) {
  const drag = React.useRef<{ x: number; width: number } | null>(null);
  const l = LIMITS[side];
  // Rechte Spalte wächst beim Ziehen nach links, die linke beim Ziehen nach rechts.
  const sign = side === "right" ? -1 : 1;
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={side === "right" ? "Breite der rechten Spalte ändern" : "Breite der linken Spalte ändern"}
      aria-valuemin={l.min}
      aria-valuemax={l.max}
      aria-valuenow={width}
      tabIndex={0}
      title="Ziehen, um die Breite zu ändern · Doppelklick: zurücksetzen"
      data-testid={`resizer-${side}`}
      className={cn("w-1.5 shrink-0 cursor-col-resize touch-none bg-transparent hover:bg-accent/25 focus-visible:bg-accent/40 focus-visible:outline-none", side === "right" ? "hidden xl:block" : "block")}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, width };
      }}
      onPointerMove={(e) => {
        if (drag.current) onChange(drag.current.width + sign * (e.clientX - drag.current.x));
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
      onDoubleClick={() => onChange(l.def)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") onChange(width - sign * KEY_STEP);
        else if (e.key === "ArrowRight") onChange(width + sign * KEY_STEP);
        else if (e.key === "Home") onChange(l.max);
        else if (e.key === "End") onChange(l.min);
        else return;
        e.preventDefault();
      }}
    />
  );
}

/**
 * Einklappbarer Abschnitt der linken Spalte (Aufgaben, Lösung, Wiedervorlage …): Überschrift mit Schalter; der Zustand
 * wird wie in der rechten Spalte im Browser gemerkt. Eingeklappt zeigt `summary` das Wichtigste in einer Zeile
 * („2/5“, „Fehler behoben“, „12.11. 09:00“). Der Inhalt bleibt gemountet – ungespeicherte Eingaben gehen nicht verloren.
 */
export function SidebarSection({
  name,
  title,
  badge,
  summary,
  action,
  children,
  testId,
}: {
  /** Schlüssel für den gemerkten Zustand und die IDs. */
  name: string;
  title: string;
  /** Kurzer Zusatz direkt hinter der Überschrift (immer sichtbar). */
  badge?: React.ReactNode;
  /** Nur eingeklappt sichtbar. */
  summary?: React.ReactNode;
  /** Nur ausgeklappt sichtbar (z. B. „Vorschlag mit KI“). */
  action?: React.ReactNode;
  children: React.ReactNode;
  testId?: string;
}) {
  const [open, setOpen] = useSidebarOpen(`links-${name}`);
  const titleId = `${name}-title`;
  const bodyId = `${name}-body`;
  return (
    <section aria-labelledby={titleId} data-testid={testId} data-open={open}>
      <div className={cn("flex min-h-6 items-center gap-2", open && "mb-1.5")}>
        <h2 id={titleId} className="shrink-0 font-semibold">
          {title}
          {badge}
        </h2>
        {!open && summary ? <span className="min-w-0 flex-1 truncate text-[12px] text-ink-3">{summary}</span> : <span className="flex-1" />}
        {open ? action : null}
        <PanelToggle open={open} onToggle={() => setOpen(!open)} controls={bodyId} label={title} />
      </div>
      <div id={bodyId} hidden={!open}>
        {children}
      </div>
    </section>
  );
}
