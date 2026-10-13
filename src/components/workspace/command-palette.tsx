"use client";

import { useQuery } from "@tanstack/react-query";
import { Command } from "cmdk";
import { Building2, Clock, Inbox, Mail, Plus, Search, Settings2, UserRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { Dialog as DialogPrimitive } from "radix-ui";
import * as React from "react";
import { StatusBadge } from "@/components/common/badges";
import { Spinner } from "@/components/ui/misc";
import { apiFetch } from "@/lib/client/api";
import type { SearchDto } from "@/lib/client/queries";
import { useWorkspace } from "@/lib/client/store";
import type { TicketStatus } from "@/generated/prisma/enums";

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = React.useState(value);
  React.useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}

const item = "flex min-h-9 items-center gap-2.5 rounded-md px-2.5 py-1.5 data-[selected=true]:bg-surface-2 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-ink-3";
const heading = "[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-ink-3";

/** Hebt die vom Server mit « » markierten Treffer hervor (ohne HTML zu interpretieren). */
function Snippet({ text }: { text: string }) {
  const parts = text.split(/[«»]/);
  return (
    <span className="block truncate text-[12px] text-ink-3">
      {parts.map((part, i) => (i % 2 === 1 ? <mark key={i} className="rounded-sm bg-accent-soft px-0.5 text-ink">{part}</mark> : <React.Fragment key={i}>{part}</React.Fragment>))}
    </span>
  );
}

/** Globale Suche und Befehle (Strg+K): Tickets per Nummer, Betreff und Volltext, Kunden, Ansprechpartner. */
export function CommandPalette({ open, onOpenChange, isAdmin, showMail }: { open: boolean; onOpenChange: (open: boolean) => void; isAdmin: boolean; showMail: boolean }) {
  const router = useRouter();
  const tabs = useWorkspace((s) => s.tabs);
  const [query, setQuery] = React.useState("");
  const debounced = useDebounced(query.trim(), 180);
  const enabled = open && (debounced.length >= 2 || /^#?\d+$/.test(debounced));
  const search = useQuery({
    queryKey: ["search", debounced],
    queryFn: ({ signal }) => apiFetch<SearchDto>("/api/v1/search", { query: { q: debounced }, signal }),
    enabled,
    staleTime: 10_000,
  });

  const close = () => {
    setQuery("");
    onOpenChange(false);
  };
  const go = (href: string) => {
    close();
    router.push(href);
  };

  const actions = [
    { label: "Neues Ticket anlegen", href: "/tickets/new", icon: Plus },
    { label: "Tickets", href: "/tickets", icon: Inbox },
    ...(showMail ? [{ label: "E-Mail-Eingang", href: "/mail", icon: Mail }] : []),
    { label: "Kunden", href: "/customers", icon: Building2 },
    { label: "Zeiterfassung", href: "/time", icon: Clock },
    ...(isAdmin ? [{ label: "Verwaltung", href: "/admin", icon: Settings2 }] : []),
  ].filter((a) => !query.trim() || a.label.toLowerCase().includes(query.trim().toLowerCase()));

  const result = enabled ? search.data : undefined;
  const nothing = enabled && !search.isFetching && result && result.tickets.length + result.organizations.length + result.contacts.length === 0 && actions.length === 0;

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/35" />
        <DialogPrimitive.Content className="fixed top-[12vh] left-1/2 z-50 w-[calc(100vw-2rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-xl border border-line bg-surface shadow-pop data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95">
          <DialogPrimitive.Title className="sr-only">Suche und Befehle</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">Tickets, Kunden und Ansprechpartner durchsuchen</DialogPrimitive.Description>
          <Command shouldFilter={false} loop>
            <div className="flex items-center gap-2.5 border-b border-line px-3.5">
              {search.isFetching ? <Spinner /> : <Search className="size-4 text-ink-3" />}
              <Command.Input value={query} onValueChange={setQuery} placeholder="Ticketnummer, Betreff, Fehlertext, Kunde …" className="h-12 flex-1 bg-transparent text-[14px] outline-none placeholder:text-ink-3" />
            </div>
            <Command.List className="scroll-thin max-h-[56vh] overflow-y-auto p-1.5">
              {nothing ? <div className="px-3 py-8 text-center text-ink-2">Keine Treffer für „{debounced}“.</div> : null}

              {result?.tickets.length ? (
                <Command.Group heading="Tickets" className={heading}>
                  {result.tickets.map((t) => (
                    <Command.Item key={t.id} value={`ticket-${t.id}`} onSelect={() => go(`/tickets/${t.number}`)} className={item}>
                      <span className="tnum w-12 shrink-0 text-[12px] text-ink-3">#{t.number}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{t.subject}</span>
                        {t.snippet ? <Snippet text={t.snippet} /> : <span className="block truncate text-[12px] text-ink-3">{t.organizationName}</span>}
                      </span>
                      <StatusBadge status={t.status as TicketStatus} />
                    </Command.Item>
                  ))}
                </Command.Group>
              ) : null}

              {result?.organizations.length ? (
                <Command.Group heading="Kunden" className={heading}>
                  {result.organizations.map((o) => (
                    <Command.Item key={o.id} value={`org-${o.id}`} onSelect={() => go(`/customers/${o.id}`)} className={item}>
                      <Building2 />
                      <span className="flex-1 truncate">{o.name}</span>
                      {o.customerNumber ? <span className="text-[12px] text-ink-3">{o.customerNumber}</span> : null}
                    </Command.Item>
                  ))}
                </Command.Group>
              ) : null}

              {result?.contacts.length ? (
                <Command.Group heading="Ansprechpartner" className={heading}>
                  {result.contacts.map((c) => (
                    <Command.Item key={c.id} value={`contact-${c.id}`} onSelect={() => go(`/customers/${c.organizationId}`)} className={item}>
                      <UserRound />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{c.name}</span>
                        <span className="block truncate text-[12px] text-ink-3">{[c.organizationName, c.email].filter(Boolean).join(" – ")}</span>
                      </span>
                    </Command.Item>
                  ))}
                </Command.Group>
              ) : null}

              {!query.trim() && tabs.length ? (
                <Command.Group heading="Geöffnete Tickets" className={heading}>
                  {tabs.map((t) => (
                    <Command.Item key={t.number} value={`tab-${t.number}`} onSelect={() => go(`/tickets/${t.number}`)} className={item}>
                      <span className="tnum w-12 shrink-0 text-[12px] text-ink-3">#{t.number}</span>
                      <span className="truncate">{t.subject}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              ) : null}

              {actions.length ? (
                <Command.Group heading="Gehe zu" className={heading}>
                  {actions.map((a) => (
                    <Command.Item key={a.href} value={`action-${a.href}`} onSelect={() => go(a.href)} className={item}>
                      <a.icon /> {a.label}
                    </Command.Item>
                  ))}
                </Command.Group>
              ) : null}
            </Command.List>
          </Command>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
