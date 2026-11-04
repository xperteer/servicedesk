import { Loader2 } from "lucide-react";
import * as React from "react";
import { initials } from "@/lib/format";
import { cn } from "@/lib/utils";

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cn("size-4 animate-spin text-ink-3", className)} aria-label="Lädt" />;
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("animate-pulse rounded bg-surface-2", className)} />;
}

export function Kbd({ children, className }: { children: React.ReactNode; className?: string }) {
  return <kbd className={cn("rounded border border-line bg-surface-2 px-1.5 py-px font-mono text-[11px] text-ink-2", className)}>{children}</kbd>;
}

const AVATAR_HUES = [212, 262, 168, 22, 330, 190, 48, 290];

function hueFor(seed: string): number {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_HUES[h % AVATAR_HUES.length]!;
}

export function Avatar({ name, size = 24, className, src }: { name: string; size?: number; className?: string; src?: string | null }) {
  if (src) {
    // Profilbild (Adresse mit Prüfsumme). Fällt die Datei aus, bleibt der Name als Text sichtbar.
    // eslint-disable-next-line @next/next/no-img-element -- Profilbild aus dem eigenen Endpunkt, keine Optimierung nötig
    return <img src={src} alt="" width={size} height={size} loading="lazy" className={cn("shrink-0 rounded-full object-cover", className)} style={{ width: size, height: size }} />;
  }
  const hue = hueFor(name);
  return (
    <span
      className={cn("inline-flex shrink-0 items-center justify-center rounded-full font-semibold select-none", className)}
      style={{ width: size, height: size, fontSize: Math.max(9, size * 0.4), background: `hsl(${hue} 55% 90%)`, color: `hsl(${hue} 55% 28%)` }}
      aria-hidden
    >
      {initials(name)}
    </span>
  );
}

/** Leerer Zustand mit Handlungsaufforderung. */
export function EmptyState({ title, hint, action, icon }: { title: string; hint?: string; action?: React.ReactNode; icon?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      {icon ? <div className="mb-3 text-ink-3 [&_svg]:size-7">{icon}</div> : null}
      <p className="text-[14px] font-medium">{title}</p>
      {hint ? <p className="mt-1 max-w-sm text-ink-2">{hint}</p> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

export function ErrorNote({ error, className }: { error: unknown; className?: string }) {
  if (!error) return null;
  const message = error instanceof Error ? error.message : String(error);
  return (
    <div role="alert" className={cn("rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-[12px] text-danger", className)}>
      {message}
    </div>
  );
}
