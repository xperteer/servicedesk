"use client";

/* eslint-disable @next/next/no-img-element -- kleine, fest hinterlegte Markendateien */
import { LogOut, Menu, Moon, Sun } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTheme } from "next-themes";
import * as React from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/overlays";
import { cn } from "@/lib/utils";
import { BrandX } from "./brand-x";
import { PortalLanguageSwitch, usePortal, usePortalText } from "./context";

function useLogout() {
  const { loginPath } = usePortal();
  return React.useCallback(async () => {
    await fetch("/api/portal/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => undefined);
    window.location.assign(loginPath);
  }, [loginPath]);
}

const subscribeNever = () => () => undefined;

function ThemeButton({ className }: { className?: string }) {
  const { resolvedTheme, setTheme } = useTheme();
  const { t } = usePortalText();
  // Erst nach dem Hydrieren ist das Farbschema bekannt (auf dem Server ist es offen).
  const mounted = React.useSyncExternalStore(subscribeNever, () => true, () => false);
  const dark = mounted && resolvedTheme === "dark";
  return (
    <button
      type="button"
      onClick={() => setTheme(dark ? "light" : "dark")}
      className={cn("inline-flex size-9 items-center justify-center rounded-full text-band-ink-2 transition-colors hover:bg-white/10 hover:text-band-ink", className)}
      aria-label={dark ? t.shell.light : t.shell.dark}
      title={dark ? t.shell.light : t.shell.dark}
    >
      {dark ? <Sun className="size-[18px]" /> : <Moon className="size-[18px]" />}
    </button>
  );
}

/** Kopfzeile des Portals: Marke, Navigation, Benutzer. Liegt auf dem dunkelblauen Kopfband, das jede Seite fortsetzt. */
export function PortalHeader() {
  const { href, me, readOnly } = usePortal();
  const pathname = usePathname();
  const logout = useLogout();
  const { t, lang } = usePortalText();
  const nav = [
    { label: t.shell.myTickets, path: "/", active: (p: string) => p === href("/") || p.startsWith(href("/tickets")) },
    { label: t.shell.knowledge, path: "/wissen", active: (p: string) => p.startsWith(href("/wissen")) },
  ];
  return (
    <header className="relative z-10">
      <div className="mx-auto flex h-16 max-w-5xl items-center gap-6 px-4 sm:px-6">
        <Link href={href("/")} className="flex shrink-0 items-center gap-3 rounded-sm" aria-label={t.shell.home}>
          <img src="/brand/xperteer-logo-white.webp" alt="" width={124} height={25} className="block" />
          <span className="hidden border-l border-band-line pl-3 text-[14px] font-normal text-band-ink-2 sm:inline">{t.shell.portal}</span>
        </Link>
        <nav aria-label={t.shell.mainNav} className="hidden items-center gap-1 md:flex">
          {nav.map((item) => {
            const active = item.active(pathname);
            return (
              <Link
                key={item.path}
                href={href(item.path)}
                aria-current={active ? "page" : undefined}
                className={cn("rounded-full px-3.5 py-1.5 text-[14px] font-medium transition-colors", active ? "bg-white/14 text-band-ink" : "text-band-ink-2 hover:bg-white/8 hover:text-band-ink")}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>
        <div className="ml-auto flex items-center gap-1">
          <PortalLanguageSwitch lang={lang} className="mr-1" />
          <ThemeButton />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="flex items-center gap-2.5 rounded-full py-1 pr-1 pl-3 text-left text-band-ink transition-colors hover:bg-white/10" aria-label={t.shell.account}>
                <span className="hidden max-w-48 truncate text-[14px] leading-tight sm:block">
                  {me?.name}
                  <span className="block truncate text-[12px] text-band-ink-2">{me?.organizationName}</span>
                </span>
                <span className="inline-flex size-8 items-center justify-center rounded-full bg-white/14 text-[13px] font-semibold" aria-hidden>
                  <span className="hidden sm:inline">{initialsOf(me?.name ?? "")}</span>
                  <Menu className="size-4 sm:hidden" />
                </span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-56 text-[14px]">
              <DropdownMenuLabel className="font-normal">
                <span className="block font-medium text-ink">{me?.name}</span>
                <span className="block text-[12px] text-ink-3">{me?.email}</span>
              </DropdownMenuLabel>
              <div className="md:hidden">
                <DropdownMenuSeparator />
                {nav.map((item) => (
                  <DropdownMenuItem key={item.path} asChild>
                    <Link href={href(item.path)}>{item.label}</Link>
                  </DropdownMenuItem>
                ))}
              </div>
              {readOnly ? null : (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => void logout()}>
                    <LogOut className="size-4" /> {t.shell.logout}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </header>
  );
}

function initialsOf(name: string): string {
  const parts = name.split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : "")).toUpperCase();
}

/**
 * Dunkelblaues Kopfband jeder Seite: Navigation, Seitentitel, Aktionen – rechts das große „X“ der Marke, angeschnitten.
 * Der Inhalt der Seite beginnt darunter auf der hellen Fläche.
 */
export function PortalBand({ eyebrow, title, subtitle, actions, children }: { eyebrow?: React.ReactNode; title: React.ReactNode; subtitle?: React.ReactNode; actions?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="relative overflow-hidden bg-band text-band-ink">
      <BrandX className="pointer-events-none absolute -top-16 -right-24 size-[26rem] opacity-[0.35] sm:-right-10 sm:size-[30rem] dark:opacity-[0.25]" />
      <PortalHeader />
      <div className="relative mx-auto max-w-5xl px-4 pt-6 pb-9 sm:px-6 sm:pt-8 sm:pb-12">
        {eyebrow ? <div className="mb-2 text-[14px] text-band-ink-2">{eyebrow}</div> : null}
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          <div className="min-w-0 max-w-2xl">
            <h1 className="text-[26px] leading-tight font-semibold tracking-[-0.01em] text-balance sm:text-[32px]">{title}</h1>
            {subtitle ? <p className="mt-2 text-[15px] text-band-ink-2">{subtitle}</p> : null}
          </div>
          {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
        </div>
        {children}
      </div>
    </div>
  );
}

/** Inhaltsbereich unter dem Kopfband. */
export function PortalMain({ children, className }: { children: React.ReactNode; className?: string }) {
  return <main className={cn("mx-auto max-w-5xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8", className)}>{children}</main>;
}

/** Fußzeile. */
export function PortalFooter() {
  const { t } = usePortalText();
  return (
    <footer className="mx-auto max-w-5xl px-4 pb-10 text-[13px] text-ink-3 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5">
        <span>{t.shell.footerCompany}</span>
        <span>{t.shell.footerHelp}</span>
      </div>
    </footer>
  );
}
