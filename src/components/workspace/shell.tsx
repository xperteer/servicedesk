"use client";

import { BookOpen, Building2, Clock, Inbox, Keyboard, LogOut, Mail, Monitor, Moon, Plus, Search, Settings2, Sun, X } from "lucide-react";
import { BrandMark } from "@/components/common/brand";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import * as React from "react";
import { Avatar, Kbd } from "@/components/ui/misc";
import { Dialog, DialogContent, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger, Tip } from "@/components/ui/overlays";
import { apiFetch } from "@/lib/client/api";
import { SHORTCUT_HELP, useHotkeys } from "@/lib/client/hotkeys";
import { mailAttentionCount, showMailInbox, useMailStatus } from "@/lib/client/mail";
import { useMeta } from "@/lib/client/queries";
import { useWorkspace } from "@/lib/client/store";
import type { SessionUser } from "@/lib/context";
import { ROLE_LABEL } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { CommandPalette } from "./command-palette";
import { NotificationsBell } from "./notifications";
import { TimerIndicator } from "./timer-indicator";

const NAV = [
  { href: "/tickets", label: "Tickets", icon: Inbox, shortcut: "G T" },
  { href: "/mail", label: "E-Mail-Eingang", icon: Mail, shortcut: "G E" },
  { href: "/customers", label: "Kunden", icon: Building2, shortcut: "G K" },
  { href: "/knowledge", label: "Wissen", icon: BookOpen, shortcut: "G W" },
  { href: "/time", label: "Zeiterfassung", icon: Clock, shortcut: "G Z" },
] as const;

const subscribeNever = () => () => undefined;

function RailLink({ href, label, shortcut, active, badge, children }: { href: string; label: string; shortcut?: string; active: boolean; badge?: number; children: React.ReactNode }) {
  return (
    <Tip label={badge ? `${label} – ${badge} zu bearbeiten` : label} shortcut={shortcut} side="right">
      <Link
        href={href}
        aria-label={badge ? `${label}, ${badge} zu bearbeiten` : label}
        aria-current={active ? "page" : undefined}
        className={cn(
          "relative flex size-9 items-center justify-center rounded-lg text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink [&_svg]:size-[18px]",
          active && "bg-accent-soft text-accent hover:bg-accent-soft hover:text-accent",
        )}
      >
        {children}
        {badge ? <span className="tnum absolute top-0.5 right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-accent px-1 text-[9px] font-semibold text-accent-ink">{badge > 99 ? "99+" : badge}</span> : null}
      </Link>
    </Tip>
  );
}

function ShortcutHelp({ open, onOpenChange, mail }: { open: boolean; onOpenChange: (open: boolean) => void; mail: boolean }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Tastaturkürzel" wide>
        <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
          {SHORTCUT_HELP.filter((group) => mail || !group.mail).map((group) => (
            <section key={group.group}>
              <h3 className="mb-1.5 font-semibold">{group.group}</h3>
              <ul className="space-y-1">
                {group.items.filter((item) => mail || !item.mail).map((item) => (
                  <li key={item.label} className="flex items-center justify-between gap-3">
                    <span className="text-ink-2">{item.label}</span>
                    <span className="flex shrink-0 items-center gap-1">
                      {item.keys.map((k) => (
                        <Kbd key={k}>{k}</Kbd>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ThemeMenuItems() {
  const { theme, setTheme } = useTheme();
  const options = [
    { value: "light", label: "Hell", icon: Sun },
    { value: "dark", label: "Dunkel", icon: Moon },
    { value: "system", label: "Wie System", icon: Monitor },
  ];
  return (
    <>
      <DropdownMenuLabel>Darstellung</DropdownMenuLabel>
      {options.map((o) => (
        <DropdownMenuItem key={o.value} onSelect={() => setTheme(o.value)} aria-checked={theme === o.value} role="menuitemradio">
          <o.icon /> {o.label}
          {theme === o.value ? <span className="ml-auto size-1.5 rounded-full bg-accent" aria-hidden /> : null}
        </DropdownMenuItem>
      ))}
    </>
  );
}

/** Rahmen des Agent Workspace: schmale Navigation, Tab-Leiste für parallel geöffnete Tickets, globale Werkzeuge. */
export function Shell({ user, children }: { user: SessionUser; children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const tabs = useWorkspace((s) => s.tabs);
  const closeTab = useWorkspace((s) => s.closeTab);
  const storedListUrl = useWorkspace((s) => s.lastListUrl);
  const ownerId = useWorkspace((s) => s.ownerId);
  const claim = useWorkspace((s) => s.claim);
  const resetWorkspace = useWorkspace((s) => s.reset);
  const [paletteOpen, setPaletteOpen] = React.useState(false);
  const [helpOpen, setHelpOpen] = React.useState(false);
  // Tabs stammen aus dem lokalen Speicher und werden erst nach der Hydration angezeigt.
  const hydrated = React.useSyncExternalStore(subscribeNever, () => true, () => false);
  // Tabs und Entwürfe liegen im Browser. Gehören sie einem anderen Benutzer (gemeinsam genutzter Rechner),
  // werden sie verworfen, bevor irgendetwas davon angezeigt wird.
  React.useEffect(() => claim(user.id), [claim, user.id]);
  const ready = hydrated && ownerId === user.id;
  const lastListUrl = ready ? storedListUrl : "/tickets";
  const meta = useMeta();
  const isAdmin = (meta.data?.me.role ?? user.role) === "ADMIN";
  // E-Mail-Eingang: nur für Benutzer, die dort etwas zu tun haben (Zuordnen bzw. eigene fehlgeschlagene Sendungen).
  const mailStatus = useMailStatus();
  const mailVisible = showMailInbox(mailStatus.data);
  const mailAttention = mailAttentionCount(mailStatus.data);

  const activeNumber = /^\/tickets\/(\d+)/.exec(pathname)?.[1];
  const activeTabIndex = tabs.findIndex((t) => String(t.number) === activeNumber);

  const close = React.useCallback(
    (number: number) => {
      const index = tabs.findIndex((t) => t.number === number);
      closeTab(number);
      if (String(number) === activeNumber) {
        const next = tabs[index + 1] ?? tabs[index - 1];
        router.push(next ? `/tickets/${next.number}` : lastListUrl);
      }
    },
    [tabs, closeTab, activeNumber, router, lastListUrl],
  );

  const stepTab = (delta: number) => {
    if (tabs.length === 0) return;
    const next = activeTabIndex === -1 ? (delta > 0 ? 0 : tabs.length - 1) : (activeTabIndex + delta + tabs.length) % tabs.length;
    router.push(`/tickets/${tabs[next]!.number}`);
  };

  useHotkeys({
    "mod+k": () => setPaletteOpen(true),
    "/": () => setPaletteOpen(true),
    n: () => router.push("/tickets/new"),
    "g t": () => router.push(lastListUrl),
    "g e": () => mailVisible && router.push("/mail"),
    "g k": () => router.push("/customers"),
    "g w": () => router.push("/knowledge"),
    "g z": () => router.push("/time"),
    "?": () => setHelpOpen(true),
    "[": () => stepTab(-1),
    "]": () => stepTab(1),
    "alt+w": () => activeNumber && close(Number(activeNumber)),
  });

  async function logout() {
    await apiFetch("/api/auth/logout", { method: "POST" });
    resetWorkspace();
    // Bewusst ein vollständiger Seitenwechsel: verwirft sämtlichen clientseitigen Zustand der Sitzung.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign("/login");
  }

  return (
    <div className="flex h-dvh overflow-hidden">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:m-2 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2">
        Zum Inhalt springen
      </a>

      {/* Schmale Hauptnavigation */}
      <nav aria-label="Hauptnavigation" className="flex w-[52px] shrink-0 flex-col items-center border-r border-line bg-surface py-2.5">
        <Link href={lastListUrl} className="mb-3 flex size-8 items-center justify-center rounded-lg transition-colors hover:bg-surface-2" aria-label="xperteer ServiceDesk – Startseite">
          <BrandMark size={22} />
        </Link>
        <div className="flex flex-col gap-1">
          {NAV.filter((item) => item.href !== "/mail" || mailVisible).map((item) => (
            <RailLink key={item.href} href={item.href === "/tickets" ? lastListUrl : item.href} label={item.label} shortcut={item.shortcut} active={pathname.startsWith(item.href)} badge={item.href === "/mail" ? mailAttention : undefined}>
              <item.icon />
            </RailLink>
          ))}
          {isAdmin ? (
            <RailLink href="/admin" label="Verwaltung" active={pathname.startsWith("/admin")}>
              <Settings2 />
            </RailLink>
          ) : null}
        </div>
        <div className="mt-auto flex flex-col items-center gap-1">
          <Tip label="Tastaturkürzel" shortcut="?" side="right">
            <button type="button" onClick={() => setHelpOpen(true)} aria-label="Tastaturkürzel anzeigen" className="flex size-9 items-center justify-center rounded-lg text-ink-3 hover:bg-surface-2 hover:text-ink">
              <Keyboard className="size-[18px]" />
            </button>
          </Tip>
          <DropdownMenu>
            <DropdownMenuTrigger aria-label={`Benutzermenü ${user.name}`} className="mt-1 rounded-full outline-offset-2">
              <Avatar name={user.name} size={30} />
            </DropdownMenuTrigger>
            <DropdownMenuContent side="right" align="end" className="w-56">
              <div className="px-2 py-1.5">
                <p className="truncate font-medium">{user.name}</p>
                <p className="truncate text-[12px] text-ink-3">
                  {user.email} – {ROLE_LABEL[user.role]}
                </p>
              </div>
              <DropdownMenuSeparator />
              <ThemeMenuItems />
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={logout}>
                <LogOut /> Abmelden
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </nav>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Kopfzeile: Ticket-Tabs und globale Werkzeuge */}
        <header className="flex h-11 shrink-0 items-stretch border-b border-line bg-surface">
          <div role="tablist" aria-label="Geöffnete Tickets" className="scroll-thin flex min-w-0 flex-1 items-stretch overflow-x-auto">
            <Link
              href={lastListUrl}
              role="tab"
              aria-selected={pathname === "/tickets"}
              className={cn(
                "flex shrink-0 items-center gap-2 border-r border-line px-3.5 text-ink-2 hover:bg-surface-2",
                pathname === "/tickets" && "bg-canvas font-medium text-ink shadow-[inset_0_-2px_0_var(--accent)]",
              )}
            >
              <Inbox className="size-4" /> Tickets
            </Link>
            {ready &&
              tabs.map((tab) => {
                const active = String(tab.number) === activeNumber;
                return (
                  <div key={tab.number} className={cn("group flex max-w-56 min-w-28 shrink items-stretch border-r border-line", active ? "bg-canvas shadow-[inset_0_-2px_0_var(--accent)]" : "hover:bg-surface-2")}>
                    <Link href={`/tickets/${tab.number}`} role="tab" aria-selected={active} title={`#${tab.number} ${tab.subject}`} className="flex min-w-0 flex-1 items-center gap-1.5 pr-1 pl-3">
                      <span className={cn("tnum shrink-0 text-[12px]", active ? "text-accent" : "text-ink-3")}>#{tab.number}</span>
                      <span className={cn("truncate", active ? "font-medium text-ink" : "text-ink-2")}>{tab.subject}</span>
                    </Link>
                    <button
                      type="button"
                      onClick={() => close(tab.number)}
                      aria-label={`Tab #${tab.number} schließen`}
                      className={cn("mr-1.5 flex size-5 shrink-0 items-center justify-center self-center rounded text-ink-3 hover:bg-line hover:text-ink", !active && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100")}
                    >
                      <X className="size-3.5" />
                    </button>
                  </div>
                );
              })}
            <Tip label="Neues Ticket" shortcut="N">
              <Link href="/tickets/new" aria-label="Neues Ticket" className={cn("flex w-10 shrink-0 items-center justify-center text-ink-3 hover:bg-surface-2 hover:text-ink", pathname === "/tickets/new" && "bg-canvas text-accent")}>
                <Plus className="size-4" />
              </Link>
            </Tip>
          </div>

          <div className="flex shrink-0 items-center gap-1 border-l border-line px-2">
            <TimerIndicator />
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="flex h-7 items-center gap-2 rounded-md border border-line bg-canvas pr-1.5 pl-2 text-ink-3 hover:border-line-strong hover:text-ink-2"
              aria-label="Suche öffnen"
            >
              <Search className="size-3.5" />
              <span className="hidden lg:inline">Suchen</span>
              <Kbd className="hidden sm:inline">Strg K</Kbd>
            </button>
            <NotificationsBell />
          </div>
        </header>

        <main id="main" className="min-h-0 flex-1 overflow-hidden">
          {ready ? children : null}
        </main>
      </div>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} isAdmin={isAdmin} showMail={mailVisible} semanticAvailable={meta.data?.ai.semanticSearch ?? false} />
      <ShortcutHelp open={helpOpen} onOpenChange={setHelpOpen} mail={mailVisible} />
    </div>
  );
}
