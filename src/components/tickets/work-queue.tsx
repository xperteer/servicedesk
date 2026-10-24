"use client";

import { ChevronLeft, ChevronRight, ListChecks, X } from "lucide-react";
import { useRouter } from "next/navigation";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/input";
import { useWorkspace } from "@/lib/client/store";

/**
 * Arbeitsmodus „Abarbeiten“: Leiste über dem Ticket mit Fortschritt, Zurück/Weiter (K/J) und „automatisch weiter nach
 * dem Senden“. Die Reihenfolge stammt aus der Liste beim Start; bearbeitete Tickets werden abgehakt.
 */
export function useWorkQueueNavigation(current: number) {
  const router = useRouter();
  const queue = useWorkspace((s) => s.queue);
  const stopQueue = useWorkspace((s) => s.stopQueue);
  const markDone = useWorkspace((s) => s.markQueueDone);
  const index = queue ? queue.numbers.indexOf(current) : -1;

  const go = React.useCallback(
    (direction: 1 | -1) => {
      if (!queue) return;
      // Weiter: nächstes noch nicht bearbeitetes Ticket nach dem aktuellen; Zurück: das vorige.
      const start = index >= 0 ? index : direction === 1 ? -1 : queue.numbers.length;
      for (let i = start + direction; i >= 0 && i < queue.numbers.length; i += direction) {
        const n = queue.numbers[i]!;
        if (direction === -1 || !queue.done.includes(n)) {
          router.push(`/tickets/${n}`);
          return;
        }
      }
      if (direction === 1) {
        toast.success(`Arbeitsmodus abgeschlossen: ${queue.done.length} von ${queue.numbers.length} Tickets bearbeitet`);
        stopQueue();
        router.push(queue.listUrl);
      }
    },
    [queue, index, router, stopQueue],
  );

  /** Nach dem Senden einer Antwort: abhaken und – falls eingestellt – zum nächsten. */
  const afterSent = React.useCallback(
    (kind: string) => {
      if (!queue || index < 0) return;
      if (kind === "INTERNAL_NOTE") return;
      markDone(current);
      if (queue.autoAdvance) setTimeout(() => go(1), 600);
    },
    [queue, index, current, markDone, go],
  );

  return { queue, index, inQueue: index >= 0, next: () => go(1), previous: () => go(-1), afterSent, markDone: () => markDone(current) };
}

export function WorkQueueBar({ nav }: { nav: ReturnType<typeof useWorkQueueNavigation> }) {
  const router = useRouter();
  const stopQueue = useWorkspace((s) => s.stopQueue);
  const setAutoAdvance = useWorkspace((s) => s.setQueueAutoAdvance);
  const { queue, index } = nav;
  if (!queue) return null;
  const done = queue.done.length;
  const total = queue.numbers.length;
  return (
    <div role="region" aria-label="Arbeitsmodus" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-accent/30 bg-accent-soft px-3 py-1.5 text-[13px]">
      <ListChecks className="size-4 shrink-0 text-accent" aria-hidden />
      <span className="min-w-0 truncate font-medium text-accent">Arbeitsmodus: {queue.label}</span>
      <span className="tnum text-ink-2">{index >= 0 ? `Ticket ${index + 1} von ${total}` : `${total} Tickets`} · {done} bearbeitet</span>
      <span className="h-1.5 w-24 overflow-hidden rounded-full bg-white/60 max-sm:hidden dark:bg-black/30" aria-hidden>
        <span className="block h-full rounded-full bg-accent" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
      </span>
      <label className="flex items-center gap-1.5 text-ink-2">
        <Checkbox checked={queue.autoAdvance} onChange={(e) => setAutoAdvance(e.target.checked)} /> Nach dem Senden weiter
      </label>
      <div className="ml-auto flex items-center gap-1">
        <Button size="sm" variant="ghost" onClick={nav.previous} disabled={index <= 0} title="Vorheriges Ticket (K)">
          <ChevronLeft /> Zurück
        </Button>
        <Button size="sm" variant="primary" onClick={nav.next} title="Nächstes Ticket (J)">
          Weiter <ChevronRight />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Arbeitsmodus beenden"
          onClick={() => {
            stopQueue();
            router.push(queue.listUrl);
          }}
        >
          <X />
        </Button>
      </div>
    </div>
  );
}
