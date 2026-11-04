"use client";

import { Copy, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

/** „123 456 789“ – wie TeamViewer die ID anzeigt. */
export function formatTeamViewerId(id: string): string {
  return id.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

/**
 * TeamViewer-ID eines Rechners (vom Monitoring-Agenten gemeldet): kopieren oder TeamViewer zum Verbinden öffnen.
 * Verbinden verlangt weiterhin die Freigabe des Kunden bzw. das Kennwort, außer der Rechner gehört zum eigenen Konto.
 */
export function TeamViewerId({ id, version, className }: { id: string; version?: string | null; className?: string }) {
  const pretty = formatTeamViewerId(id);
  return (
    <span className={cn("inline-flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px]", className)} data-testid="teamviewer-id">
      <span className="text-ink-3">TeamViewer</span>
      <span className="tnum font-medium text-ink">{pretty}</span>
      {version ? <span className="text-ink-3">(Version {version})</span> : null}
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard.writeText(id);
          toast.success(`TeamViewer-ID ${pretty} kopiert`);
        }}
        className="inline-flex items-center gap-0.5 rounded text-ink-2 hover:text-accent"
        aria-label={`TeamViewer-ID ${pretty} kopieren`}
      >
        <Copy className="size-3" aria-hidden /> Kopieren
      </button>
      <a
        href={`https://start.teamviewer.com/${encodeURIComponent(id)}`}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-0.5 font-medium text-accent hover:underline"
        title="Öffnet TeamViewer und verbindet mit diesem Rechner (Kennwort oder Freigabe des Kunden nötig)"
      >
        <ExternalLink className="size-3" aria-hidden /> Verbinden
      </a>
    </span>
  );
}
