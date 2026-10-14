"use client";

import * as React from "react";
import { initials } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * Logo eines Kunden – oder, ohne Logo, seine Initialen. Das Bild kommt ausschließlich aus der eigenen Dateiablage
 * (`/api/v1/organizations/:id/logo`); der Browser ruft nie die Website des Kunden auf. Logos stehen auf einer hellen
 * Kachel, damit dunkle oder transparente Logos auch im dunklen Erscheinungsbild lesbar bleiben.
 */
export function OrgLogo({ name, logoUrl, size = 24, className }: { name: string; logoUrl: string | null | undefined; size?: number; className?: string }) {
  const [failed, setFailed] = React.useState<string | null>(null);
  const radius = Math.max(4, Math.round(size / 5));
  if (logoUrl && failed !== logoUrl) {
    return (
      <span
        className={cn("inline-flex shrink-0 items-center justify-center overflow-hidden border border-line bg-white", className)}
        style={{ width: size, height: size, borderRadius: radius, padding: Math.max(1, Math.round(size / 12)) }}
        data-testid="org-logo"
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- eigene, angemeldete API-Route; Größe und Format unbekannt */}
        <img src={logoUrl} alt={`Logo ${name}`} className="size-full object-contain" loading="lazy" decoding="async" onError={() => setFailed(logoUrl)} />
      </span>
    );
  }
  return (
    <span
      className={cn("inline-flex shrink-0 items-center justify-center bg-surface-2 font-semibold text-ink-2 select-none", className)}
      style={{ width: size, height: size, borderRadius: radius, fontSize: Math.max(9, size * 0.38) }}
      aria-hidden
      data-testid="org-initials"
    >
      {initials(name)}
    </span>
  );
}
