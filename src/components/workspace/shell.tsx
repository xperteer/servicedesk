"use client";

import { Activity, BellRing, BookOpen, Building2, ChartColumnBig, Clock, Inbox, Keyboard, LogOut, Mail, Menu, Monitor, Moon, Plus, Search, Settings2, Sun, X } from "lucide-react";
import { BrandLogo } from "@/components/common/brand";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import * as React from "react";
import { Avatar, Kbd } from "@/components/ui/misc";
import { Dialog, DialogContent, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger, SheetContent, Tip } from "@/components/ui/overlays";
import { apiFetch } from "@/lib/client/api";
import { SHORTCUT_HELP, useHotkeys } from "@/lib/client/hotkeys";
import { mailAttentionCount, showMailInbox, useMailStatus } from "@/lib/client/mail";
import { disablePush } from "@/lib/client/push";
import { useMeta } from "@/lib/client/queries";
import { useWorkspace } from "@/lib/client/store";
import { useVisualViewportHeight } from "@/lib/client/viewport";
import type { SessionUser } from "@/lib/context";
import { ROLE_LABEL } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { CommandPalette } from "./command-palette";
import { NotificationsBell } from "./notifications";
import { TimerIndicator } from "./timer-indicator";

const NAV = [
  { href: "/tickets", label: "Tickets", short: "Tickets", icon: Inbox, shortcut: "G T" },
  { href: "/mail", label: "E-Mail-Eingang", short: "E-Mail", icon: Mail, shortcut: "G E" },
  { href: "/customers", label: "Kunden", short: "Kunden", icon: Building2, shortcut: "G K" },
  { href: "/monitoring", label: "Monitoring", short: "Monitoring", icon: Activity, shortcut: "G M" },
  { href: "/knowledge", label: "Wissen", short: "Wissen", icon: BookOpen, shortcut: "G W" },
  { href: "/time", label: "Zeiterfassung", short: "Zeiten", icon: Clock, shortcut: "G Z" },
  { href: "/reports", label: "Auswertung", short: "Auswertung", icon: ChartColumnBig, shortcut: "G A" },
] as const;

const subscribeNever = () => () => undefined;

/** Eintrag der Hauptnavigation: Symbol mit kurzer Beschriftung darunter – ohne Darüberfahren erkennbar. */
function RailLink({ href, label, short, shortcut, active, badge, children }: { href: string; label: string; short: string; shortcut?: string; active: boolean; badge?: number; children: React.ReactNode }) {
  return (
    <Tip label={badge ? `${label} – ${badge} zu bearbeiten` : label} shortcut={shortcut} side="right">
      <Link
        href={href}
        aria-label={badge ? `${label}, ${badge} zu bearbeiten` : label}
        aria-current={active ? "page" : undefined}
        className={cn(
          "relative flex h-[46px] w-[64px] flex-col items-center justify-center gap-[3px] rounded-lg text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink [&_svg]:size-[18px]",
          active && "bg-accent-soft text-accent hover:bg-accent-soft hover:text-accent",
        )}
      >
        {children}
        <span className="max-w-full truncate px-0.5 text-[10.5px] leading-none font-medium" aria-hidden>
          {short}
        </span>
        {badge ? <span className="tnum absolute top-0.5 right-2.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-accent px-1 text-[9px] font-semibold text-accent-ink">{badge > 99 ? "99+" : badge}</span> : null}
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

/** Eintrag der unteren Navigation (Smartphone): Symbol über kurzer Beschriftung, mindestens 44 × 56 px. */
function BottomNavLink({ href, label, active, badge, icon: Icon, onClick }: { href?: string; label: string; active: boolean; badge?: number; icon: React.ComponentType<{ className?: string }>; onClick?: () => void }) {
  const className = cn("relative flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium text-ink-3", active && "text-accent");
  const content = (
    <>
      <span className={cn("flex h-7 w-12 items-center justify-center rounded-full transition-colors", active && "bg-accent-soft")}>
        <Icon className="size-5" />
      </span>
      <span className="max-w-full truncate px-0.5">{label}</span>
      {badge ? <span className="tnum absolute top-1 left-[calc(50%+0.4rem)] flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold text-accent-ink">{badge > 99 ? "99+" : badge}</span> : null}
    </>
  );
  if (!href) {
    return (
      <button type="button" onClick={onClick} aria-haspopup="dialog" className={className}>
        {content}
      </button>
    );
  }
  return (
    <Link href={href} aria-label={badge ? `${label}, ${badge} zu bearbeiten` : label} aria-current={active ? "page" : undefined} className={className}>
      {content}
    </Link>
  );
}

/** „Mehr“ auf dem Smartphone: übrige Bereiche, Darstellung und Abmelden – was am Arbeitsplatz in der Seitenleiste steht. */
function MoreSheet({ open, onOpenChange, user, isAdmin, pathname, onLogout }: { open: boolean; onOpenChange: (open: boolean) => void; user: SessionUser; isAdmin: boolean; pathname: string; onLogout: () => void }) {
  const { theme, setTheme } = useTheme();
  const row = "flex h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-[15px] hover:bg-surface-2 [&_svg]:size-5 [&_svg]:text-ink-3";
  const links = [
    { href: "/time", label: "Zeiterfassung", icon: Clock },
    { href: "/reports", label: "Auswertung", icon: ChartColumnBig },
    ...(isAdmin ? [{ href: "/admin", label: "Verwaltung", icon: Settings2 }] : []),
    { href: "/profile", label: "Mein Profil · Benachrichtigungen", icon: BellRing },
  ];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <SheetContent title="Mehr" bodyClassName="p-2">
        <nav aria-label="Weitere Bereiche">
          {links.map((l) => (
            <Link key={l.href} href={l.href} onClick={() => onOpenChange(false)} aria-current={pathname.startsWith(l.href) ? "page" : undefined} className={cn(row, pathname.startsWith(l.href) && "bg-accent-soft text-accent [&_svg]:text-accent")}>
              <l.icon /> {l.label}
            </Link>
          ))}
        </nav>
        <div className="mx-1 my-2 h-px bg-line" />
        <p className="px-3 pt-1 pb-2 text-[12px] font-medium text-ink-3" id="more-theme">
          Darstellung
        </p>
        <div role="radiogroup" aria-labelledby="more-theme" className="mx-1 grid grid-cols-3 gap-1 rounded-lg bg-surface-2 p-1">
          {(
            [
              { value: "light", label: "Hell", icon: Sun },
              { value: "dark", label: "Dunkel", icon: Moon },
              { value: "system", label: "System", icon: Monitor },
            ] as const
          ).map((o) => (
            <button key={o.value} type="button" role="radio" aria-checked={theme === o.value} onClick={() => setTheme(o.value)} className={cn("flex h-11 items-center justify-center gap-1.5 rounded-md text-[13px] text-ink-2", theme === o.value && "bg-surface font-medium text-ink shadow-sm")}>
              <o.icon className="size-4" /> {o.label}
            </button>
          ))}
        </div>
        <div className="mx-1 my-3 h-px bg-line" />
        <div className="flex items-center gap-3 px-3 pb-1">
          <Avatar name={user.name} size={36} />
          <div className="min-w-0">
            <p className="truncate font-medium">{user.name}</p>
            <p className="truncate text-[12px] text-ink-3">
              {user.email} – {ROLE_LABEL[user.role]}
            </p>
          </div>
        </div>
        <button type="button" onClick={onLogout} className={cn(row, "mt-1")}>
          <LogOut /> Abmelden
        </button>
      </SheetContent>
    </Dialog>
  );
}

/** Farbe der Browserleiste folgt der gewählten Darstellung (nicht nur der des Systems). */
function useThemeColorMeta() {
  const { resolvedTheme } = useTheme();
  React.useEffect(() => {
    if (!resolvedTheme) return;
    const color = resolvedTheme === "dark" ? "#181d25" : "#ffffff";
    document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((meta) => (meta.content = color));
  }, [resolvedTheme]);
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
  const [moreOpen, setMoreOpen] = React.useState(false);
  useVisualViewportHeight();
  useThemeColorMeta();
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

  // Der aktive Tab bleibt sichtbar – auf schmalen Bildschirmen scrollt die Tab-Leiste mit.
  React.useEffect(() => {
    if (!activeNumber) return;
    document.querySelector(`[data-tab-number="${activeNumber}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeNumber, ready]);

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
    "g m": () => router.push("/monitoring"),
    "g w": () => router.push("/knowledge"),
    "g z": () => router.push("/time"),
    "g a": () => router.push("/reports"),
    "?": () => setHelpOpen(true),
    "[": () => stepTab(-1),
    "]": () => stepTab(1),
    "alt+w": () => activeNumber && close(Number(activeNumber)),
  });

  async function logout() {
    // Push auf diesem Gerät abmelden: Nach dem Abmelden (z. B. gemeinsam genutzter Rechner) kommen keine Nachrichten mehr.
    await disablePush().catch(() => undefined);
    await apiFetch("/api/auth/logout", { method: "POST" });
    resetWorkspace();
    // Bewusst ein vollständiger Seitenwechsel: verwirft sämtlichen clientseitigen Zustand der Sitzung.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign("/login");
  }

  return (
    // Höhe: sichtbarer Bereich (auf Touch-Geräten über der Bildschirmtastatur); seitlich Abstand zu Kamera und Rundungen.
    <div className="flex h-app flex-col overflow-hidden pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:m-2 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2">
        Zum Inhalt springen
      </a>

      {/* Kopfzeile: Ticket-Tabs und globale Werkzeuge */}
      {/* Smartphone: Abstand zur Statusleiste (als App vom Startbildschirm); die Tab-Leiste scrollt waagerecht. */}
      <header className="flex h-11 shrink-0 items-stretch border-b border-line bg-surface max-md:h-[calc(3rem+env(safe-area-inset-top))] max-md:pt-[env(safe-area-inset-top)]">
        {/* Marke oben links: Schriftzug xperteer, daneben „ServiceDesk“ – führt zur Startseite. */}
        <Link href="/" aria-label="xperteer ServiceDesk – Startseite" data-testid="brand-home" className="flex shrink-0 items-center gap-2 border-r border-line px-3 hover:bg-surface-2 max-md:px-2.5">
          <BrandLogo width={104} className="max-md:hidden" />
          <BrandLogo width={72} className="md:hidden" />
          <span className="text-[14px] font-semibold tracking-tight text-ink max-md:hidden">ServiceDesk</span>
        </Link>
        <div role="tablist" aria-label="Geöffnete Tickets" className="scroll-thin flex min-w-0 flex-1 items-stretch overflow-x-auto max-md:scroll-x-touch">
          <Link
            href={lastListUrl}
            role="tab"
            aria-selected={pathname === "/tickets"}
            className={cn(
              "flex shrink-0 items-center gap-2 border-r border-line px-3.5 text-ink-2 hover:bg-surface-2",
              pathname === "/tickets" && "bg-canvas font-medium text-ink shadow-[inset_0_-2px_0_var(--accent)]",
            )}
          >
            <Inbox className="size-4" /> <span className="max-md:sr-only">Tickets</span>
          </Link>
          {ready &&
            tabs.map((tab) => {
              const active = String(tab.number) === activeNumber;
              return (
                <div key={tab.number} data-tab-number={tab.number} className={cn("group flex max-w-56 min-w-28 shrink items-stretch border-r border-line max-md:max-w-44 max-md:min-w-32 max-md:shrink-0", active ? "bg-canvas shadow-[inset_0_-2px_0_var(--accent)]" : "hover:bg-surface-2")}>
                  <Link href={`/tickets/${tab.number}`} role="tab" aria-selected={active} title={`#${tab.number} ${tab.subject}`} className="flex min-w-0 flex-1 items-center gap-1.5 pr-1 pl-3">
                    <span className={cn("tnum shrink-0 text-[12px]", active ? "text-accent" : "text-ink-3")}>#{tab.number}</span>
                    <span className={cn("truncate", active ? "font-medium text-ink" : "text-ink-2")}>{tab.subject}</span>
                  </Link>
                  <button
                    type="button"
                    onClick={() => close(tab.number)}
                    aria-label={`Tab #${tab.number} schließen`}
                    // Mit Touch immer sichtbar (kein Darüberfahren) und groß genug zum Antippen.
                    className={cn("mr-1.5 flex size-5 shrink-0 items-center justify-center self-center rounded text-ink-3 hover:bg-line hover:text-ink pointer-coarse:mr-0.5 pointer-coarse:size-9", !active && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100")}
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              );
            })}
          <Tip label="Neues Ticket" shortcut="N">
            <Link href="/tickets/new" aria-label="Neues Ticket" className={cn("flex w-10 shrink-0 items-center justify-center text-ink-3 hover:bg-surface-2 hover:text-ink pointer-coarse:w-11", pathname === "/tickets/new" && "bg-canvas text-accent")}>
              <Plus className="size-4" />
            </Link>
          </Tip>
        </div>

        <div className="flex shrink-0 items-center gap-1 border-l border-line px-2 max-md:gap-0.5 max-md:px-1">
          <TimerIndicator />
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            className="flex h-7 items-center gap-2 rounded-md border border-line bg-canvas pr-1.5 pl-2 text-ink-3 hover:border-line-strong hover:text-ink-2 pointer-coarse:h-10 pointer-coarse:px-3 max-md:border-0 max-md:bg-transparent max-md:px-2.5"
            aria-label="Suche öffnen"
          >
            <Search className="size-3.5 pointer-coarse:size-[18px]" />
            <span className="hidden lg:inline">Suchen</span>
            {/* Tastaturkürzel nur mit Maus und Tastatur anzeigen. */}
            <Kbd className="hidden sm:inline pointer-coarse:hidden">Strg K</Kbd>
          </button>
          <NotificationsBell />
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* Schmale Hauptnavigation */}
        <nav aria-label="Hauptnavigation" className="flex w-[72px] shrink-0 flex-col items-center border-r border-line bg-surface py-2 max-md:hidden">
          <div className="flex flex-col gap-1">
            {NAV.filter((item) => item.href !== "/mail" || mailVisible).map((item) => (
              <RailLink key={item.href} href={item.href === "/tickets" ? lastListUrl : item.href} label={item.label} short={item.short} shortcut={item.shortcut} active={pathname.startsWith(item.href)} badge={item.href === "/mail" ? mailAttention : undefined}>
                <item.icon />
              </RailLink>
            ))}
            {isAdmin ? (
              <RailLink href="/admin" label="Verwaltung" short="Verwaltung" active={pathname.startsWith("/admin")}>
                <Settings2 />
              </RailLink>
            ) : null}
          </div>
          <div className="mt-auto flex flex-col items-center gap-1">
            <Tip label="Tastaturkürzel" shortcut="?" side="right">
              {/* Mit Touch-Bedienung ohne Tastatur bedeutungslos. */}
              <button type="button" onClick={() => setHelpOpen(true)} aria-label="Tastaturkürzel anzeigen" className="flex size-9 items-center justify-center rounded-lg text-ink-3 hover:bg-surface-2 hover:text-ink pointer-coarse:hidden">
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
                <DropdownMenuItem onSelect={() => router.push("/profile")}>
                  <BellRing /> Mein Profil · Benachrichtigungen
                </DropdownMenuItem>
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

          <main id="main" className="min-h-0 flex-1 overflow-hidden">
            {ready ? children : null}
          </main>

          {/* Smartphone: Hauptnavigation unten – mit dem Daumen erreichbar; verschwindet während der Eingabe (globals.css). */}
          <nav aria-label="Hauptnavigation" data-mobile-nav className="flex shrink-0 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] md:hidden">
            <BottomNavLink href={lastListUrl} label="Tickets" icon={Inbox} active={pathname.startsWith("/tickets")} />
            {mailVisible ? <BottomNavLink href="/mail" label="E-Mail" icon={Mail} active={pathname.startsWith("/mail")} badge={mailAttention} /> : null}
            <BottomNavLink href="/customers" label="Kunden" icon={Building2} active={pathname.startsWith("/customers")} />
            <BottomNavLink href="/knowledge" label="Wissen" icon={BookOpen} active={pathname.startsWith("/knowledge")} />
            <BottomNavLink label="Mehr" icon={Menu} active={moreOpen || pathname.startsWith("/time") || pathname.startsWith("/reports") || pathname.startsWith("/admin") || pathname.startsWith("/profile")} onClick={() => setMoreOpen(true)} />
          </nav>
        </div>
      </div>

      <MoreSheet open={moreOpen} onOpenChange={setMoreOpen} user={user} isAdmin={isAdmin} pathname={pathname} onLogout={logout} />

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} isAdmin={isAdmin} showMail={mailVisible} semanticAvailable={meta.data?.ai.semanticSearch ?? false} />
      <ShortcutHelp open={helpOpen} onOpenChange={setHelpOpen} mail={mailVisible} />
    </div>
  );
}
