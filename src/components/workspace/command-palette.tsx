"use client";

import { useQuery } from "@tanstack/react-query";
import { Command } from "cmdk";
import { Activity, BookOpen, Building2, ChartColumnBig, Clock, Inbox, Mail, Plus, Search, Settings2, Sparkles, UserRound, Zap } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { Dialog as DialogPrimitive } from "radix-ui";
import * as React from "react";
import { StatusBadge } from "@/components/common/badges";
import { Snippet } from "@/components/common/snippet";
import { Spinner } from "@/components/ui/misc";
import { apiFetch } from "@/lib/client/api";
import { MACRO_EVENT, useMacros, type MacroEventDetail } from "@/lib/client/automation";
import type { SearchDto } from "@/lib/client/queries";
import { useWorkspace } from "@/lib/client/store";
import { cn } from "@/lib/utils";
import type { TicketStatus } from "@/generated/prisma/enums";

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = React.useState(value);
  React.useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}

const item = "flex min-h-9 pointer-coarse:min-h-12 items-center gap-2.5 rounded-md px-2.5 py-1.5 data-[selected=true]:bg-surface-2 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-ink-3";
const heading = "[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-ink-3";

/**
 * Globale Suche und Befehle (Strg+K): Tickets per Nummer, Betreff und Volltext, Kunden, Ansprechpartner,
 * Wissensartikel. „Semantisch“ ergänzt die Vektorsuche (die Suchanfrage geht dafür an Azure OpenAI) – nur, wenn die
 * KI eingeschaltet und eingerichtet ist; die Wahl bleibt bis zum Neuladen erhalten.
 */
export function CommandPalette({ open, onOpenChange, isAdmin, showMail, semanticAvailable }: { open: boolean; onOpenChange: (open: boolean) => void; isAdmin: boolean; showMail: boolean; semanticAvailable: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const tabs = useWorkspace((s) => s.tabs);
  // In einer Ticketansicht: Makros für dieses Ticket.
  const ticketNumber = /^\/tickets\/(\d+)$/.exec(pathname ?? "")?.[1];
  const macros = useMacros({ enabled: open && Boolean(ticketNumber) });
  const [query, setQuery] = React.useState("");
  const [semanticChoice, setSemanticChoice] = React.useState(false);
  const semantic = semanticChoice && semanticAvailable;
  // Semantisch erst nach einer kurzen Tipppause: Jede Anfrage ist ein (kleiner) kostenpflichtiger Aufruf.
  const debounced = useDebounced(query.trim(), semantic ? 600 : 180);
  const enabled = open && (debounced.length >= 2 || /^#?\d+$/.test(debounced));
  const search = useQuery({
    queryKey: ["search", debounced, semantic],
    queryFn: ({ signal }) => apiFetch<SearchDto>("/api/v1/search", { query: { q: debounced, ...(semantic ? { semantic: 1 } : {}) }, signal }),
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
    { label: "Monitoring", href: "/monitoring", icon: Activity },
    { label: "Wissen", href: "/knowledge", icon: BookOpen },
    { label: "Zeiterfassung", href: "/time", icon: Clock },
    { label: "Auswertung", href: "/reports", icon: ChartColumnBig },
    ...(isAdmin ? [{ label: "Verwaltung", href: "/admin", icon: Settings2 }] : []),
  ].filter((a) => !query.trim() || a.label.toLowerCase().includes(query.trim().toLowerCase()));

  const q = query.trim().toLowerCase();
  const macroItems = ticketNumber ? (macros.data ?? []).filter((m) => m.actions && (!q || `makro ${m.name.toLowerCase()}`.includes(q))).slice(0, q ? 8 : 5) : [];
  const runMacro = (macroId: string | null) => {
    close();
    window.dispatchEvent(new CustomEvent<MacroEventDetail>(MACRO_EVENT, { detail: { ticketNumber: Number(ticketNumber), macroId } }));
  };

  const result = enabled ? search.data : undefined;
  const nothing = enabled && !search.isFetching && result && result.tickets.length + result.organizations.length + result.contacts.length + result.articles.length === 0 && actions.length === 0 && macroItems.length === 0;

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/35" />
        {/* Smartphone: oben angeschlagen über die volle Breite – die Tastatur braucht den unteren Teil. */}
        <DialogPrimitive.Content className="fixed top-[12vh] left-1/2 z-50 w-[calc(100vw-2rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-xl border border-line bg-surface shadow-pop data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 max-sm:top-0 max-sm:w-full max-sm:max-w-none max-sm:rounded-t-none max-sm:border-x-0 max-sm:border-t-0 max-sm:pt-[env(safe-area-inset-top)]">
          <DialogPrimitive.Title className="sr-only">Suche und Befehle</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">Tickets, Kunden und Ansprechpartner durchsuchen</DialogPrimitive.Description>
          <Command shouldFilter={false} loop>
            <div className="flex items-center gap-2.5 border-b border-line px-3.5">
              {search.isFetching ? <Spinner /> : <Search className="size-4 text-ink-3" />}
              <Command.Input value={query} onValueChange={setQuery} placeholder="Ticketnummer, Betreff, Fehlertext, Kunde …" className="h-12 min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-ink-3" />
              {semanticAvailable ? (
                <button
                  type="button"
                  aria-pressed={semantic}
                  onClick={() => setSemanticChoice((v) => !v)}
                  title="Zusätzlich nach Bedeutung suchen (KI-Suchindex). Die Suchanfrage wird dafür an Azure OpenAI übermittelt."
                  className={cn("flex h-7 shrink-0 items-center gap-1 rounded-md border px-2 text-[12px] pointer-coarse:h-9", semantic ? "border-violet/40 bg-violet-soft text-violet" : "border-line text-ink-3 hover:text-ink-2")}
                >
                  <Sparkles className="size-3.5" /> <span className="max-sm:sr-only">Semantisch</span>
                </button>
              ) : null}
              <DialogPrimitive.Close className="-mr-1.5 hidden h-10 shrink-0 items-center rounded-md px-2 text-[14px] font-medium text-accent pointer-coarse:flex">Abbrechen</DialogPrimitive.Close>
            </div>
            {result?.semantic.requested && !result.semantic.used && result.semantic.reason ? <p className="border-b border-line px-3.5 py-1.5 text-[12px] text-ink-3">Nur Volltextsuche: {result.semantic.reason}</p> : null}
            <Command.List className="scroll-thin max-h-[56vh] overflow-y-auto overscroll-contain p-1.5 max-sm:max-h-[calc(var(--app-height,100dvh)-4rem-env(safe-area-inset-top))]">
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
                      {t.semantic ? <Sparkles className="text-violet!" aria-label="inhaltlich ähnlich" /> : null}
                      <StatusBadge status={t.status as TicketStatus} />
                    </Command.Item>
                  ))}
                </Command.Group>
              ) : null}

              {result?.articles.length ? (
                <Command.Group heading="Wissen" className={heading}>
                  {result.articles.map((a) => (
                    <Command.Item key={a.id} value={`article-${a.id}`} onSelect={() => go(`/knowledge/${a.number}`)} className={item}>
                      <BookOpen />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{a.title}</span>
                        {a.snippet ? <Snippet text={a.snippet} /> : <span className="block truncate text-[12px] text-ink-3">{a.organizationName ?? "Allgemein"}</span>}
                      </span>
                      {a.semantic ? <Sparkles className="text-violet!" aria-label="inhaltlich ähnlich" /> : null}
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

              {ticketNumber && (macroItems.length > 0 || !q || "makro anwenden".includes(q)) ? (
                <Command.Group heading={`Makros für #${ticketNumber}`} className={heading}>
                  {macroItems.map((m) => (
                    <Command.Item key={m.id} value={`macro-${m.id}`} onSelect={() => runMacro(m.id)} className={item}>
                      <Zap /> <span className="truncate">Makro: {m.name}</span>
                    </Command.Item>
                  ))}
                  <Command.Item value="macro-picker" onSelect={() => runMacro(null)} className={item}>
                    <Zap /> Makro anwenden …
                  </Command.Item>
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
