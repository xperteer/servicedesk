"use client";

import { Timer } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { Tip } from "@/components/ui/overlays";
import { useTimers, type TimersDto } from "@/lib/client/queries";
import { formatClock } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Liefert die fortlaufend aktualisierte Laufzeit eines Timers (Serverstand + lokal verstrichene Zeit). */
export function useElapsed(timer: TimersDto["timers"][number] | undefined, fetchedAt: number): number {
  const [now, setNow] = React.useState(() => Date.now());
  const running = timer?.state === "RUNNING";
  React.useEffect(() => {
    if (!running) return;
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [running, fetchedAt]);
  if (!timer) return 0;
  return timer.elapsedSeconds + (running ? Math.max(0, Math.floor((now - fetchedAt) / 1000)) : 0);
}

/** Anzeige des laufenden Timers in der Kopfzeile – führt zum zugehörigen Ticket. */
export function TimerIndicator() {
  const timers = useTimers();
  const running = timers.data?.timers.find((t) => t.state === "RUNNING");
  const elapsed = useElapsed(running, timers.dataUpdatedAt);
  const paused = timers.data?.timers.filter((t) => t.state === "PAUSED") ?? [];
  if (!running && paused.length === 0) return null;
  const target = running ?? paused[0]!;
  return (
    <Tip label={running ? `Timer läuft auf #${running.ticket.number} ${running.ticket.subject}` : `${paused.length} pausierte${paused.length === 1 ? "r" : ""} Timer`}>
      <Link
        href={`/tickets/${target.ticket.number}`}
        className={cn("tnum flex h-7 items-center gap-1.5 rounded-md px-2 pointer-coarse:h-9", running ? "bg-accent-soft font-medium text-accent" : "text-ink-3 hover:bg-surface-2")}
        aria-label={running ? `Laufender Timer, Ticket ${running.ticket.number}` : "Pausierte Timer"}
      >
        <Timer className="size-3.5" />
        {running ? (
          formatClock(elapsed)
        ) : (
          <>
            {paused.length}
            <span className="max-sm:hidden"> pausiert</span>
          </>
        )}
      </Link>
    </Tip>
  );
}
