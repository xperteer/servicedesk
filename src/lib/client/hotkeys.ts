"use client";

import * as React from "react";

type Handler = (event: KeyboardEvent) => void;
type HotkeyMap = Record<string, Handler>;

/**
 * Tastaturkürzel mit Sequenzen ("g t") und Modifikatoren ("mod+k").
 * Einfache Tasten greifen nicht, solange in einem Eingabefeld getippt wird.
 */
const registrations = new Set<React.RefObject<HotkeyMap>>();
let pendingPrefix: string | null = null;
let pendingTimer: ReturnType<typeof setTimeout> | undefined;
let listening = false;

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.getAttribute("role") === "textbox";
}

/** Bedienelemente, die Enter und Leertaste selbst auswerten (Link folgen, Schaltfläche auslösen). */
function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.closest('a[href],button,summary,[role="button"],[role="tab"],[role="combobox"],[role="menuitem"],[role="option"]') !== null;
}

function keyOf(event: KeyboardEvent): string {
  let key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  let ctrl = event.ctrlKey || event.metaKey;
  let alt = event.altKey;
  const printableSymbol = event.key.length === 1 && !/[\p{L}\p{N}]/u.test(event.key);
  if (alt && !ctrl && /^Key[A-Z]$/.test(event.code)) {
    // Alt+Buchstabe liefert auf macOS ein Sonderzeichen; maßgeblich ist die physische Taste.
    key = event.code.slice(3).toLowerCase();
  } else if (printableSymbol && alt) {
    // AltGr meldet der Browser als Strg+Alt. Auf deutschen Tastaturen entstehen so z. B. „[“ und „]“ –
    // das Zeichen zählt dann ohne Modifikatoren. Gleiches gilt für Sonderzeichen über die Wahltaste (macOS).
    ctrl = false;
    alt = false;
  }
  return `${ctrl ? "mod+" : ""}${alt ? "alt+" : ""}${key}`;
}

function find(combo: string): Handler | undefined {
  // Zuletzt registrierte Komponente gewinnt (z. B. Ticketansicht vor globaler Shell).
  for (const ref of [...registrations].reverse()) {
    const handler = ref.current?.[combo];
    if (handler) return handler;
  }
  return undefined;
}

function hasSequenceStartingWith(prefix: string): boolean {
  for (const ref of registrations) {
    if (Object.keys(ref.current ?? {}).some((k) => k.startsWith(`${prefix} `))) return true;
  }
  return false;
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.isComposing) return;
  const combo = keyOf(event);
  const hasModifier = combo.includes("mod+") || combo.includes("alt+");
  if (isTypingTarget(event.target) && !hasModifier && event.key !== "Escape") return;
  // Enter und Leertaste gehören dem fokussierten Bedienelement.
  if ((event.key === "Enter" || event.key === " ") && isInteractiveTarget(event.target)) return;
  // In geöffneten Dialogen/Menüs keine einfachen Kürzel auslösen.
  if (!hasModifier && event.key !== "Escape" && document.querySelector('[role="dialog"],[role="menu"],[role="listbox"]')) return;

  if (pendingPrefix) {
    const handler = find(`${pendingPrefix} ${combo}`);
    pendingPrefix = null;
    clearTimeout(pendingTimer);
    if (handler) {
      event.preventDefault();
      handler(event);
      return;
    }
  }
  const handler = find(combo);
  if (handler) {
    event.preventDefault();
    handler(event);
    return;
  }
  if (!hasModifier && hasSequenceStartingWith(combo)) {
    pendingPrefix = combo;
    clearTimeout(pendingTimer);
    pendingTimer = setTimeout(() => (pendingPrefix = null), 1200);
  }
}

export function useHotkeys(map: HotkeyMap, enabled = true): void {
  const ref = React.useRef<HotkeyMap>(map);
  React.useEffect(() => {
    ref.current = map;
  });
  React.useEffect(() => {
    if (!enabled) return;
    registrations.add(ref);
    if (!listening) {
      window.addEventListener("keydown", onKeyDown);
      listening = true;
    }
    return () => {
      registrations.delete(ref);
    };
  }, [enabled]);
}

/** `mail`: nur anzeigen, wenn der Benutzer den E-Mail-Eingang sieht. */
export const SHORTCUT_HELP: { group: string; mail?: boolean; items: { keys: string[]; label: string; mail?: boolean }[] }[] = [
  {
    group: "Überall",
    items: [
      { keys: ["Strg", "K"], label: "Suche und Befehle öffnen" },
      { keys: ["/"], label: "Suche öffnen" },
      { keys: ["N"], label: "Neues Ticket" },
      { keys: ["G", "T"], label: "Zu den Tickets" },
      { keys: ["G", "E"], label: "Zum E-Mail-Eingang", mail: true },
      { keys: ["G", "K"], label: "Zu den Kunden" },
      { keys: ["G", "M"], label: "Zum Monitoring" },
      { keys: ["G", "W"], label: "Zum Wissen" },
      { keys: ["G", "Z"], label: "Zur Zeiterfassung" },
      { keys: ["G", "A"], label: "Zur Auswertung" },
      { keys: ["["], label: "Vorheriger Ticket-Tab" },
      { keys: ["]"], label: "Nächster Ticket-Tab" },
      { keys: ["Alt", "W"], label: "Aktuellen Ticket-Tab schließen" },
      { keys: ["?"], label: "Diese Übersicht" },
    ],
  },
  {
    group: "Ticketliste",
    items: [
      { keys: ["J"], label: "Nächste Zeile" },
      { keys: ["K"], label: "Vorherige Zeile" },
      { keys: ["Enter"], label: "Ticket öffnen" },
      { keys: ["X"], label: "Zeile auswählen" },
      { keys: ["Esc"], label: "Auswahl aufheben" },
    ],
  },
  {
    group: "E-Mail-Eingang",
    mail: true,
    items: [
      { keys: ["J"], label: "Nächste E-Mail" },
      { keys: ["K"], label: "Vorherige E-Mail" },
    ],
  },
  {
    group: "Ticket",
    items: [
      { keys: ["R"], label: "Öffentliche Antwort schreiben" },
      { keys: ["I"], label: "Interne Notiz schreiben" },
      { keys: ["A"], label: "Mir zuweisen" },
      { keys: ["T"], label: "Timer starten oder pausieren" },
      { keys: ["M"], label: "Makro anwenden" },
      { keys: ["J"], label: "Arbeitsmodus: nächstes Ticket" },
      { keys: ["K"], label: "Arbeitsmodus: vorheriges Ticket" },
      { keys: ["Strg", "Enter"], label: "Nachricht senden" },
    ],
  },
];
