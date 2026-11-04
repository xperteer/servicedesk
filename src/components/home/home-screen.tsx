"use client";

import Link from "next/link";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import { useViews, type ViewDto } from "@/lib/client/queries";

/**
 * Startseite: eine Kachel je Ticketliste (gespeicherte Ansicht). Die Zahl stammt von der Ansichten-Schnittstelle und
 * ist dieselbe wie im Zähler der Liste. Ein Klick öffnet die Liste mit genau diesem Filter.
 */
export function HomeScreen() {
  const views = useViews();
  return (
    <div className="mx-auto w-full max-w-5xl space-y-5 p-4 sm:p-6">
      <header>
        <h1 className="text-[20px] font-semibold">Start</h1>
        <p className="text-[13px] text-ink-2">Ihre Ticketlisten. Ein Klick öffnet die Liste mit der aktuellen Anzahl.</p>
      </header>

      {views.isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label="Wird geladen">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-28" />
          ))}
        </div>
      ) : views.error ? (
        <ErrorNote error={views.error} />
      ) : views.data && views.data.length > 0 ? (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="home-tiles">
          {views.data.map((v) => (
            <li key={v.id}>
              <ViewTile view={v} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[13px] text-ink-2">
          Noch keine Ticketlisten. Unter <Link href="/tickets" className="text-accent hover:underline">Tickets</Link> lassen sich Ansichten anlegen.
        </p>
      )}
    </div>
  );
}

function ViewTile({ view }: { view: ViewDto }) {
  return (
    <Link
      href={`/tickets?view=${encodeURIComponent(view.id)}`}
      className="group flex min-h-28 flex-col justify-between gap-3 rounded-lg border border-line bg-surface p-4 transition-colors hover:border-accent/50 hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent"
    >
      <span className="flex items-start justify-between gap-2">
        <span className="font-medium group-hover:text-accent">{view.name}</span>
        <span className="shrink-0 rounded bg-surface-2 px-1.5 py-px text-[11px] text-ink-3">{view.shared ? "Gemeinsam" : "Persönlich"}</span>
      </span>
      <span className="tnum text-[28px] font-semibold leading-none" aria-label={`${view.count} Tickets`}>
        {view.count}
      </span>
    </Link>
  );
}
