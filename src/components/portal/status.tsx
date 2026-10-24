"use client";

import type { PortalStatus } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { usePortalText } from "./context";

const STYLE: Record<PortalStatus, string> = {
  received: "bg-accent-soft text-accent",
  in_progress: "bg-progress-soft text-progress",
  waiting_for_you: "bg-warn-soft text-warn ring-1 ring-warn/30",
  solved: "bg-ok-soft text-ok",
  closed: "bg-surface-2 text-ink-3",
};

const DOT: Record<PortalStatus, string> = {
  received: "bg-accent",
  in_progress: "bg-progress",
  waiting_for_you: "bg-warn",
  solved: "bg-ok",
  closed: "bg-ink-3",
};

/** Status aus Sicht des Kunden. „Wartet auf Ihre Rückmeldung“ ist bewusst der einzige warme Ton im Portal. */
export function PortalStatusPill({ status, className }: { status: PortalStatus; className?: string }) {
  const { t } = usePortalText();
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[13px] font-medium whitespace-nowrap", STYLE[status], className)}>
      <span className={cn("size-1.5 rounded-full", DOT[status])} aria-hidden />
      {t.status[status]}
    </span>
  );
}
