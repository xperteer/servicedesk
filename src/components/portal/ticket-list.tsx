"use client";

import { Plus, Search } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import { usePortalTickets } from "@/lib/client/portal";
import { formatDate, formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import { usePortal } from "./context";
import { PortalBand, PortalFooter, PortalMain } from "./shell";
import { PortalStatusPill } from "./status";

type Filter = "open" | "done" | "all";

function greeting(now = new Date()): string {
  const hour = Number(new Intl.DateTimeFormat("de-DE", { hour: "numeric", hourCycle: "h23", timeZone: "Europe/Berlin" }).format(now));
  return hour < 11 ? "Guten Morgen" : hour < 18 ? "Guten Tag" : "Guten Abend";
}

/** Startseite: die Tickets des Ansprechpartners (bzw. seiner Firma) mit Filter und Suche. */
export function PortalTicketList() {
  const { href, me, loginPath } = usePortal();
  const [filter, setFilter] = React.useState<Filter>("open");
  const [text, setText] = React.useState("");
  const [q, setQ] = React.useState("");
  const [page, setPage] = React.useState(1);
  React.useEffect(() => {
    const t = setTimeout(() => {
      setQ(text.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [text]);
  const tickets = usePortalTickets(loginPath, filter, q, page);
  const counts = tickets.data?.counts;
  const tabs: { key: Filter; label: string; count?: number }[] = [
    { key: "open", label: "Offen", count: counts?.open },
    { key: "done", label: "Erledigt", count: counts?.done },
    { key: "all", label: "Alle" },
  ];
  const firstName = me?.name.split(" ")[0] ?? "";
  const waiting = counts?.waitingForYou ?? 0;

  return (
    <>
      <PortalBand
        title={`${greeting()}${firstName ? `, ${firstName}` : ""}`}
        subtitle={
          waiting > 0
            ? `${waiting === 1 ? "Ein Ticket wartet" : `${waiting} Tickets warten`} auf Ihre Rückmeldung.`
            : me?.seesAllCompanyTickets
              ? `Hier sehen Sie alle Tickets von ${me.organizationName}.`
              : "Hier sehen Sie Ihre Tickets beim xperteer Support."
        }
        actions={
          <Link href={href("/tickets/neu")} className="inline-flex h-11 items-center gap-2 rounded-full bg-white px-5 text-[15px] font-semibold text-band shadow-sm transition-colors hover:bg-[#eef0fb] dark:text-[#1d2357]">
            <Plus className="size-[18px]" /> Neues Ticket
          </Link>
        }
      />
      <PortalMain>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div role="tablist" aria-label="Tickets filtern" className="inline-flex rounded-full border border-line bg-surface p-1">
            {tabs.map((tab) => (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={filter === tab.key}
                onClick={() => {
                  setFilter(tab.key);
                  setPage(1);
                }}
                className={cn("rounded-full px-4 py-1.5 text-[14px] font-medium transition-colors", filter === tab.key ? "bg-band text-band-ink" : "text-ink-2 hover:text-ink")}
              >
                {tab.label}
                {tab.count !== undefined ? <span className={cn("ml-1.5 tnum", filter === tab.key ? "text-band-ink-2" : "text-ink-3")}>{tab.count}</span> : null}
              </button>
            ))}
          </div>
          <label className="relative w-full sm:w-72">
            <span className="sr-only">Tickets durchsuchen</span>
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
            <input
              type="search"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Betreff oder Ticketnummer"
              className="h-10 w-full rounded-full border border-line-strong bg-surface pr-4 pl-9 text-[14px] placeholder:text-ink-3 focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/25 focus-visible:outline-none"
            />
          </label>
        </div>

        <ErrorNote error={tickets.error} />
        <section aria-label="Tickets" className="overflow-hidden rounded-xl border border-line bg-surface">
          {tickets.isLoading ? (
            <div className="space-y-3 p-5">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-12" />
              ))}
            </div>
          ) : tickets.data && tickets.data.items.length > 0 ? (
            <ul>
              {tickets.data.items.map((t) => (
                <li key={t.number} className="border-b border-line last:border-b-0">
                  <Link
                    href={href(`/tickets/${t.number}`)}
                    className={cn("group grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 px-4 py-3.5 transition-colors hover:bg-surface-2/60 sm:grid-cols-[minmax(0,1fr)_13rem_7rem] sm:px-5", t.status === "waiting_for_you" && "shadow-[inset_3px_0_0_var(--warn)]")}
                  >
                    <span className="min-w-0">
                      <span className="line-clamp-2 block font-medium text-ink group-hover:text-accent sm:truncate">{t.subject}</span>
                      <span className="mt-0.5 block text-[13px] text-ink-3">
                        <span className="tnum">#{t.number}</span>, eröffnet am {formatDate(t.createdAt)}
                        {t.openedBy ? ` von ${t.openedBy}` : ""}
                      </span>
                    </span>
                    <span className="col-start-1 sm:col-start-auto">
                      <PortalStatusPill status={t.status} />
                    </span>
                    <span className="row-start-1 col-start-2 text-right text-[13px] text-ink-3 sm:row-start-auto sm:col-start-auto" title={`Letzte Aktivität: ${formatDate(t.lastActivityAt)}`}>
                      {formatRelative(t.lastActivityAt)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <div className="px-6 py-14 text-center">
              <p className="text-[17px] font-medium">{q ? "Keine Tickets gefunden." : filter === "open" ? "Keine offenen Tickets." : "Noch keine Tickets."}</p>
              <p className="mt-1.5 text-ink-3">{q ? "Versuchen Sie einen anderen Suchbegriff oder die Ticketnummer." : "Wenn Sie etwas brauchen, eröffnen Sie ein Ticket – wir melden uns."}</p>
              {!q ? (
                <Link href={href("/tickets/neu")} className="mt-5 inline-flex h-10 items-center gap-2 rounded-full bg-accent px-5 font-medium text-accent-ink hover:bg-accent-hover">
                  <Plus className="size-4" /> Neues Ticket
                </Link>
              ) : null}
            </div>
          )}
        </section>
        {tickets.data && tickets.data.total > tickets.data.pageSize ? (
          <div className="mt-4 flex items-center justify-between text-[14px] text-ink-2">
            <span>
              {(page - 1) * tickets.data.pageSize + 1}–{Math.min(page * tickets.data.pageSize, tickets.data.total)} von {tickets.data.total}
            </span>
            <span className="flex gap-2">
              <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="rounded-full border border-line-strong bg-surface px-4 py-1.5 disabled:opacity-40">
                Zurück
              </button>
              <button type="button" disabled={page * tickets.data.pageSize >= tickets.data.total} onClick={() => setPage((p) => p + 1)} className="rounded-full border border-line-strong bg-surface px-4 py-1.5 disabled:opacity-40">
                Weiter
              </button>
            </span>
          </div>
        ) : null}
      </PortalMain>
      <PortalFooter />
    </>
  );
}
