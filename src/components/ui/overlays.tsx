"use client";

import { X } from "lucide-react";
import { ContextMenu as ContextMenuPrimitive, Dialog as DialogPrimitive, DropdownMenu as DropdownPrimitive, Popover as PopoverPrimitive, Tooltip as TooltipPrimitive } from "radix-ui";
import * as React from "react";
import { cn } from "@/lib/utils";

const popSurface = "z-50 rounded-lg border border-line bg-surface text-ink shadow-pop data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95";

// ───────── Dialog ─────────

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

export function DialogContent({ title, description, children, className, wide }: { title: string; description?: string; children: React.ReactNode; className?: string; wide?: boolean }) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/35 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
      <DialogPrimitive.Content
        className={cn(
          "fixed top-[8vh] left-1/2 z-50 flex max-h-[84vh] w-[calc(100vw-2rem)] -translate-x-1/2 flex-col rounded-xl border border-line bg-surface shadow-pop data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95",
          wide ? "max-w-3xl" : "max-w-lg",
          // Smartphone: bildschirmfüllend, damit Formulare samt Tastatur Platz haben und nichts aus dem Bild ragt.
          "max-sm:inset-0 max-sm:h-app max-sm:max-h-none max-sm:w-full max-sm:max-w-none max-sm:translate-x-0 max-sm:rounded-none max-sm:border-0 max-sm:data-[state=open]:zoom-in-100 max-sm:data-[state=open]:slide-in-from-bottom-4",
          className,
        )}
      >
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-line px-5 py-3.5 max-sm:px-4 max-sm:pt-[max(0.875rem,env(safe-area-inset-top))]">
          <div>
            <DialogPrimitive.Title className="text-[15px] font-semibold">{title}</DialogPrimitive.Title>
            {description ? <DialogPrimitive.Description className="mt-0.5 text-[12px] text-ink-2">{description}</DialogPrimitive.Description> : <DialogPrimitive.Description className="sr-only">{title}</DialogPrimitive.Description>}
          </div>
          <DialogPrimitive.Close className="-mr-1 rounded-md p-1 text-ink-3 hover:bg-surface-2 hover:text-ink pointer-coarse:-my-1 pointer-coarse:p-2.5" aria-label="Schließen">
            <X className="size-4" />
          </DialogPrimitive.Close>
        </div>
        <div className="scroll-thin overflow-y-auto px-5 py-4 max-sm:flex-1 max-sm:px-4 max-sm:pb-[max(1rem,env(safe-area-inset-bottom))]">{children}</div>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

// ───────── Blatt (Sheet) ─────────

/**
 * Blatt für Smartphone und Tablet: von unten (Smartphone, mit Griff) oder von der Seite (Tablet). Technisch ein Dialog
 * – mit Fokusfalle, Escape und Schließen über den Hintergrund. Der Kopf bleibt stehen, der Inhalt scrollt.
 */
export function SheetContent({
  title,
  description,
  side = "bottom",
  children,
  className,
  bodyClassName,
  headerExtra,
}: {
  title: string;
  description?: string;
  side?: "bottom" | "right" | "left";
  children: React.ReactNode;
  className?: string;
  bodyClassName?: string;
  /** Zusätzliche Bedienelemente im Kopf (z. B. Sprungmarken), unter dem Titel. */
  headerExtra?: React.ReactNode;
}) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/35 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
      <DialogPrimitive.Content
        className={cn(
          "fixed z-50 flex flex-col border-line bg-surface shadow-pop outline-none data-[state=open]:animate-in data-[state=open]:duration-200",
          side === "bottom" && "inset-x-0 bottom-0 max-h-[calc(var(--app-height,100dvh)-2.5rem)] rounded-t-2xl border-t pb-[env(safe-area-inset-bottom)] data-[state=open]:slide-in-from-bottom-8",
          side === "right" && "inset-y-0 right-0 h-app w-[min(26rem,100vw)] border-l pr-[env(safe-area-inset-right)] data-[state=open]:slide-in-from-right-8",
          side === "left" && "inset-y-0 left-0 h-app w-[min(20rem,85vw)] border-r pl-[env(safe-area-inset-left)] data-[state=open]:slide-in-from-left-8",
          className,
        )}
      >
        {side === "bottom" ? <div className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-line-strong" aria-hidden /> : null}
        <div className={cn("shrink-0 border-b border-line", side === "bottom" ? "pt-1" : "pt-[env(safe-area-inset-top)]")}>
          <div className="flex items-center justify-between gap-3 px-4 py-2">
            <div className="min-w-0">
              <DialogPrimitive.Title className="truncate text-[15px] font-semibold">{title}</DialogPrimitive.Title>
              {description ? <DialogPrimitive.Description className="truncate text-[12px] text-ink-2">{description}</DialogPrimitive.Description> : <DialogPrimitive.Description className="sr-only">{title}</DialogPrimitive.Description>}
            </div>
            <DialogPrimitive.Close className="-mr-2 flex size-10 shrink-0 items-center justify-center rounded-md text-ink-3 hover:bg-surface-2 hover:text-ink" aria-label="Schließen">
              <X className="size-5" />
            </DialogPrimitive.Close>
          </div>
          {headerExtra}
        </div>
        <div className={cn("scroll-thin min-h-0 flex-1 overflow-y-auto overscroll-contain", bodyClassName)}>{children}</div>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

export function DialogFooter({ children }: { children: React.ReactNode }) {
  return <div className="mt-5 flex items-center justify-end gap-2">{children}</div>;
}

// ───────── Popover ─────────

export const Popover = PopoverPrimitive.Root;
export const PopoverTrigger = PopoverPrimitive.Trigger;
export const PopoverAnchor = PopoverPrimitive.Anchor;
export const PopoverClose = PopoverPrimitive.Close;

export function PopoverContent({ className, align = "start", sideOffset = 4, ...props }: React.ComponentProps<typeof PopoverPrimitive.Content>) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content align={align} sideOffset={sideOffset} className={cn(popSurface, "p-0 outline-none", className)} {...props} />
    </PopoverPrimitive.Portal>
  );
}

// ───────── Menüs ─────────

const menuItem =
  "relative flex h-8 pointer-coarse:h-11 items-center gap-2 rounded-md px-2 text-[13px] outline-none select-none data-[highlighted]:bg-surface-2 data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:size-4 [&_svg]:text-ink-3";

export const DropdownMenu = DropdownPrimitive.Root;
export const DropdownMenuTrigger = DropdownPrimitive.Trigger;

export function DropdownMenuContent({ className, align = "start", sideOffset = 4, ...props }: React.ComponentProps<typeof DropdownPrimitive.Content>) {
  return (
    <DropdownPrimitive.Portal>
      <DropdownPrimitive.Content align={align} sideOffset={sideOffset} className={cn(popSurface, "min-w-44 p-1", className)} {...props} />
    </DropdownPrimitive.Portal>
  );
}
export function DropdownMenuItem({ className, danger, ...props }: React.ComponentProps<typeof DropdownPrimitive.Item> & { danger?: boolean }) {
  return <DropdownPrimitive.Item className={cn(menuItem, danger && "text-danger [&_svg]:text-danger", className)} {...props} />;
}
export function DropdownMenuLabel({ className, ...props }: React.ComponentProps<typeof DropdownPrimitive.Label>) {
  return <DropdownPrimitive.Label className={cn("px-2 pt-1.5 pb-1 text-[11px] font-medium text-ink-3", className)} {...props} />;
}
export function DropdownMenuSeparator() {
  return <DropdownPrimitive.Separator className="-mx-1 my-1 h-px bg-line" />;
}
export const DropdownMenuSub = DropdownPrimitive.Sub;
export function DropdownMenuSubTrigger({ className, ...props }: React.ComponentProps<typeof DropdownPrimitive.SubTrigger>) {
  return <DropdownPrimitive.SubTrigger className={cn(menuItem, "data-[state=open]:bg-surface-2", className)} {...props} />;
}
export function DropdownMenuSubContent({ className, ...props }: React.ComponentProps<typeof DropdownPrimitive.SubContent>) {
  return (
    <DropdownPrimitive.Portal>
      <DropdownPrimitive.SubContent sideOffset={6} className={cn(popSurface, "min-w-40 p-1", className)} {...props} />
    </DropdownPrimitive.Portal>
  );
}

export const ContextMenu = ContextMenuPrimitive.Root;
export const ContextMenuTrigger = ContextMenuPrimitive.Trigger;
export function ContextMenuContent({ className, ...props }: React.ComponentProps<typeof ContextMenuPrimitive.Content>) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Content className={cn(popSurface, "min-w-52 p-1", className)} {...props} />
    </ContextMenuPrimitive.Portal>
  );
}
export function ContextMenuItem({ className, danger, ...props }: React.ComponentProps<typeof ContextMenuPrimitive.Item> & { danger?: boolean }) {
  return <ContextMenuPrimitive.Item className={cn(menuItem, danger && "text-danger", className)} {...props} />;
}
export function ContextMenuSeparator() {
  return <ContextMenuPrimitive.Separator className="-mx-1 my-1 h-px bg-line" />;
}
export function ContextMenuLabel({ className, ...props }: React.ComponentProps<typeof ContextMenuPrimitive.Label>) {
  return <ContextMenuPrimitive.Label className={cn("px-2 pt-1.5 pb-1 text-[11px] font-medium text-ink-3", className)} {...props} />;
}
export const ContextMenuSub = ContextMenuPrimitive.Sub;
export function ContextMenuSubTrigger({ className, ...props }: React.ComponentProps<typeof ContextMenuPrimitive.SubTrigger>) {
  return <ContextMenuPrimitive.SubTrigger className={cn(menuItem, "data-[state=open]:bg-surface-2", className)} {...props} />;
}
export function ContextMenuSubContent({ className, ...props }: React.ComponentProps<typeof ContextMenuPrimitive.SubContent>) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.SubContent sideOffset={6} className={cn(popSurface, "min-w-40 p-1", className)} {...props} />
    </ContextMenuPrimitive.Portal>
  );
}

// ───────── Tooltip ─────────

export const TooltipProvider = TooltipPrimitive.Provider;

export function Tip({ label, shortcut, children, side = "bottom" }: { label: string; shortcut?: string; children: React.ReactNode; side?: "top" | "bottom" | "left" | "right" }) {
  return (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content side={side} sideOffset={6} className="z-[60] flex items-center gap-2 rounded-md bg-ink px-2 py-1 text-[12px] text-surface shadow-pop">
          {label}
          {shortcut ? <kbd className="rounded bg-surface/20 px-1 font-mono text-[11px]">{shortcut}</kbd> : null}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}
