"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

const OPEN_HINT = "Zum Vergrößern mit der Maus darauf zeigen; Klick öffnet das Bild in einem neuen Tab";

/**
 * Bereinigtes HTML einer Nachricht. Große Bilder (Screenshots in E-Mails) erscheinen verkleinert; beim Darüberfahren
 * mit der Maus – oder per Tastatur mit dem Fokus – zeigt eine Vorschau das Bild groß. Ein Klick (oder Enter) öffnet
 * es in einem neuen Tab; auf Touch-Geräten ohne Mauszeiger entfällt die Vorschau, das Antippen öffnet das Bild.
 * Kleine Bilder (Logos in Signaturen) bleiben unverändert. Bilder in Links behalten das Verhalten des Links.
 *
 * Das HTML muss serverseitig bereinigt sein (sanitizeRichText bzw. sanitizeEmailHtml): Bilder stammen dann nur aus
 * eigenen Anhängen.
 */
export function RichHtml({ html, className }: { html: string; className?: string }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [preview, setPreview] = React.useState<{ src: string; alt: string } | null>(null);

  React.useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const mark = (img: HTMLImageElement) => {
      // Noch nicht geladen (oder defekt): Größe unbekannt – erneut prüfen, sobald das Bild da ist.
      if (!img.complete || img.naturalWidth === 0) return;
      // Verkleinert ist ein Bild, wenn es breiter oder höher dargestellt wird, als es ist (Rahmen für Nachrichtenbilder).
      const shrunk = img.naturalWidth > img.clientWidth + 1 || img.naturalHeight > img.clientHeight + 1;
      const zoomable = shrunk && img.clientWidth > 0 && !img.closest("a");
      img.dataset.zoomable = zoomable ? "true" : "false";
      if (zoomable) {
        img.tabIndex = 0;
        img.title = OPEN_HINT;
      } else {
        img.removeAttribute("tabindex");
        img.removeAttribute("title");
      }
    };
    const images = Array.from(root.querySelectorAll("img"));
    const markAll = () => images.forEach(mark);
    const onLoad = (e: Event) => mark(e.currentTarget as HTMLImageElement);
    images.forEach((img) => img.addEventListener("load", onLoad));
    markAll();
    // Ändert sich die Breite der Spalte (Fenstergröße, Seitenleiste), ändert sich auch, welches Bild verkleinert ist.
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(markAll);
    resize?.observe(root);
    return () => {
      images.forEach((img) => img.removeEventListener("load", onLoad));
      resize?.disconnect();
    };
  }, [html]);

  // Die Vorschau verschwindet, sobald die Seite scrollt oder das Fenster den Fokus verliert – sie bliebe sonst stehen,
  // obwohl der Mauszeiger nicht mehr über dem Bild ist.
  React.useEffect(() => {
    if (!preview) return;
    const close = () => setPreview(null);
    window.addEventListener("scroll", close, { capture: true, passive: true });
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("scroll", close, { capture: true });
      window.removeEventListener("blur", close);
    };
  }, [preview]);

  const zoomTarget = (target: EventTarget | null): HTMLImageElement | null =>
    target instanceof HTMLImageElement && target.dataset.zoomable === "true" ? target : null;
  const show = (target: EventTarget | null) => {
    const img = zoomTarget(target);
    if (img) setPreview({ src: img.currentSrc || img.src, alt: img.alt });
  };
  const hide = (target: EventTarget | null) => {
    if (zoomTarget(target)) setPreview(null);
  };
  const open = (img: HTMLImageElement) => {
    setPreview(null);
    window.open(img.currentSrc || img.src, "_blank", "noopener,noreferrer");
  };

  return (
    <>
      <div
        ref={ref}
        className={cn("rich-text rich-text-message", className)}
        onMouseOver={(e) => show(e.target)}
        onMouseOut={(e) => hide(e.target)}
        onFocus={(e) => show(e.target)}
        onBlur={(e) => hide(e.target)}
        onClick={(e) => {
          const img = zoomTarget(e.target);
          if (img) open(img);
        }}
        onKeyDown={(e) => {
          const img = zoomTarget(e.target);
          if (!img) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            open(img);
          } else if (e.key === "Escape") {
            setPreview(null);
          }
        }}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {preview
        ? createPortal(
            // Reine Darstellung: Die Vorschau nimmt keine Mausereignisse an (sonst flackerte sie) und ist für
            // Screenreader ausgeblendet – das Bild im Text trägt bereits Alternativtext und Hinweis.
            <div className="image-preview" role="presentation" aria-hidden="true" data-testid="image-preview">
              {/* eslint-disable-next-line @next/next/no-img-element -- Anhang aus dem eigenen Speicher, Größe unbekannt */}
              <img src={preview.src} alt="" />
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
