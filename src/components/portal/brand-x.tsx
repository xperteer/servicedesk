import * as React from "react";

/**
 * Das „X“ aus dem Schriftzug, groß und mit dem Verlauf des Logos (Dunkelblau → Blau): das wiedererkennbare Element
 * des Portals im Kopfband und auf der Anmeldeseite. Rein dekorativ.
 */
export function BrandX({ className }: { className?: string }) {
  const id = React.useId();
  return (
    <svg viewBox="0 0 100 100" className={className} aria-hidden focusable="false" preserveAspectRatio="xMidYMid meet">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#6f7be0" />
          <stop offset="1" stopColor="#1b8bcd" />
        </linearGradient>
      </defs>
      <path d="M8 4 L92 96 M92 4 L8 96" stroke={`url(#${id})`} strokeWidth="2.6" strokeLinecap="square" fill="none" />
    </svg>
  );
}
