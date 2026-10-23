"use client";

import * as React from "react";

/**
 * Bildschirmgrößen des Arbeitsbereichs – dieselben Grenzen wie die Tailwind-Stufen `md` und `lg`.
 *  - Smartphone (< 768 px): eine Spalte, Navigation unten, Details des Tickets in einem Blatt.
 *  - Tablet (768–1023 px): schmale Navigation links, Details des Tickets in einer Seitenleiste zum Ausklappen.
 *  - ab 1024 px: Eigenschaften links neben dem Verlauf (wie am Arbeitsplatz).
 */
export const PHONE_MEDIA_QUERY = "(max-width: 767.98px)";
export const BELOW_LG_MEDIA_QUERY = "(max-width: 1023.98px)";

/** Trifft eine Media Query zu? Beim Server-Rendering: nein (der Arbeitsbereich rendert erst nach der Hydration). */
export function useMediaQuery(query: string): boolean {
  const subscribe = React.useCallback(
    (onChange: () => void) => {
      const mql = window.matchMedia(query);
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    },
    [query],
  );
  return React.useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/**
 * Höhe des sichtbaren Bereichs als CSS-Variable `--app-height` – für Touch-Geräte.
 *
 * Unter iOS verkleinert die Bildschirmtastatur nur den sichtbaren Ausschnitt (visualViewport), nicht `100dvh`:
 * Ein Rahmen mit `height: 100dvh` ragte dann unter die Tastatur, der Editor verschwände dahinter. Mit der Höhe des
 * sichtbaren Ausschnitts bleibt der Editor über der Tastatur. Beim Zoomen mit zwei Fingern bleibt der Wert unverändert,
 * damit sich das Layout nicht mitbewegt. Ohne visualViewport (oder mit Maus) gilt `100dvh` (siehe globals.css).
 */
export function useVisualViewportHeight(): void {
  React.useEffect(() => {
    const vv = window.visualViewport;
    if (!vv || !window.matchMedia("(pointer: coarse)").matches) return;
    const root = document.documentElement;
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (Math.abs(vv.scale - 1) > 0.01) return;
        root.style.setProperty("--app-height", `${Math.round(vv.height)}px`);
        // iOS schiebt beim Öffnen der Tastatur die ganze Seite nach oben; der Rahmen passt jetzt selbst hinein.
        if (window.scrollY !== 0) window.scrollTo(0, 0);
      });
    };
    update();
    vv.addEventListener("resize", update);
    return () => {
      cancelAnimationFrame(frame);
      vv.removeEventListener("resize", update);
      root.style.removeProperty("--app-height");
    };
  }, []);
}
