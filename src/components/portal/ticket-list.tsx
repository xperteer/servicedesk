"use client";

import { Plus, Search } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import { usePortalTickets } from "@/lib/client/portal";
import { cn } from "@/lib/utils";
import { usePortal, usePortalText } from "./context";
import { PortalBand, PortalFooter, PortalMain } from "./shell";
import { PortalStatusPill } from "./status";

type Filter = "open" | "done" | "all";

/** Startseite: die Tickets des Ansprechpartners (bzw. seiner Firma) mit Filter und Suche. */
export function PortalTicketList() {
  const { href, me, loginPath } = usePortal();
  const { t: words, fmt } = usePortalText();
  const tx = words.list;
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
    { key: "open", label: tx.open, count: counts?.open },
    { key: "done", label: tx.done, count: counts?.done },
    { key: "all", label: tx.all },
  ];
  const firstName = me?.name.split(" ")[0] ?? "";
  const waiting = counts?.waitingForYou ?? 0;

  return (
    <>
      <PortalBand
        title={`${tx.greeting(fmt.berlinHour())}${firstName ? `, ${firstName}` : ""}`}
        subtitle={waiting > 0 ? tx.waiting(waiting) : me?.seesAllCompanyTickets ? tx.company(me.organizationName) : tx.own}
        actions={
          <Link href={href("/tickets/neu")} className="inline-flex h-11 items-center gap-2 rounded-full bg-white px-5 text-[15px] font-semibold text-band shadow-sm transition-colors hover:bg-[#eef0fb] dark:text-[#1d2357]">
            <Plus className="size-[18px]" /> {tx.newTicket}
          </Link>
        }
      />
      <PortalMain>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div role="tablist" aria-label={tx.filter} className="inline-flex rounded-full border border-line bg-surface p-1">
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
            <span className="sr-only">{tx.search}</span>
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
            <input
              type="search"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={tx.searchPlaceholder}
              className="h-10 w-full rounded-full border border-line-strong bg-surface pr-4 pl-9 text-[14px] placeholder:text-ink-3 focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/25 focus-visible:outline-none"
            />
          </label>
        </div>

        <ErrorNote error={tickets.error} />
        <section aria-label={tx.tickets} className="overflow-hidden rounded-xl border border-line bg-surface">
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
                        <span className="tnum">#{t.number}</span>
                        {tx.openedOn(fmt.date(t.createdAt))}
                        {t.openedByYou ? tx.openedBy(words.detail.you) : t.openedBy ? tx.openedBy(t.openedBy) : ""}
                      </span>
                    </span>
                    <span className="col-start-1 sm:col-start-auto">
                      <PortalStatusPill status={t.status} />
                    </span>
                    <span className="row-start-1 col-start-2 text-right text-[13px] text-ink-3 sm:row-start-auto sm:col-start-auto" title={tx.lastActivity(fmt.date(t.lastActivityAt))}>
                      {fmt.relative(t.lastActivityAt)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <div className="px-6 py-14 text-center">
              <p className="text-[17px] font-medium">{q ? tx.noneFound : filter === "open" ? tx.noneOpen : tx.none}</p>
              <p className="mt-1.5 text-ink-3">{q ? tx.noneFoundHint : tx.noneHint}</p>
              {!q ? (
                <Link href={href("/tickets/neu")} className="mt-5 inline-flex h-10 items-center gap-2 rounded-full bg-accent px-5 font-medium text-accent-ink hover:bg-accent-hover">
                  <Plus className="size-4" /> {tx.newTicket}
                </Link>
              ) : null}
            </div>
          )}
        </section>
        {tickets.data && tickets.data.total > tickets.data.pageSize ? (
          <div className="mt-4 flex items-center justify-between text-[14px] text-ink-2">
            <span>
              {tx.range((page - 1) * tickets.data.pageSize + 1, Math.min(page * tickets.data.pageSize, tickets.data.total), tickets.data.total)}
            </span>
            <span className="flex gap-2">
              <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="rounded-full border border-line-strong bg-surface px-4 py-1.5 disabled:opacity-40">
                {tx.previous}
              </button>
              <button type="button" disabled={page * tickets.data.pageSize >= tickets.data.total} onClick={() => setPage((p) => p + 1)} className="rounded-full border border-line-strong bg-surface px-4 py-1.5 disabled:opacity-40">
                {tx.next}
              </button>
            </span>
          </div>
        ) : null}
      </PortalMain>
      <PortalFooter />
    </>
  );
}
