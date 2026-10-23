import { AlarmClock, CirclePause, Star, TriangleAlert } from "lucide-react";
import type { BillingStatus, SatisfactionRating, TicketPriority, TicketStatus, TimeEntryStatus } from "@/generated/prisma/enums";
import { formatDue } from "@/lib/format";
import { BILLING_LABEL, PRIORITY_LABEL, SATISFACTION_EMOJI, SATISFACTION_LABEL, STATUS_LABEL, TIME_STATUS_LABEL } from "@/lib/labels";
import { cn } from "@/lib/utils";
import type { SlaState } from "@/modules/tickets/sla";

const pill = "inline-flex h-5 items-center gap-1 rounded px-1.5 text-[11px] font-medium whitespace-nowrap";

const STATUS_STYLE: Record<TicketStatus, string> = {
  NEW: "bg-accent text-accent-ink",
  OPEN: "bg-warn-soft text-warn",
  PENDING: "bg-violet-soft text-violet",
  WAITING_THIRD_PARTY: "bg-accent-soft text-accent",
  ON_HOLD: "bg-surface-2 text-ink-2",
  SOLVED: "bg-ok-soft text-ok",
  CLOSED: "border border-line text-ink-3",
};

export function StatusBadge({ status, className }: { status: TicketStatus; className?: string }) {
  return <span className={cn(pill, STATUS_STYLE[status], className)}>{STATUS_LABEL[status]}</span>;
}

/** Priorität als Balkenzeichen – „Normal“ bleibt bewusst unauffällig. */
export function PriorityMark({ priority, withLabel = true }: { priority: TicketPriority; withLabel?: boolean }) {
  const level = { LOW: 1, NORMAL: 2, HIGH: 3, URGENT: 4 }[priority];
  const color = priority === "URGENT" ? "bg-danger" : priority === "HIGH" ? "bg-warn" : "bg-ink-3";
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap", priority === "URGENT" ? "font-medium text-danger" : priority === "HIGH" ? "text-warn" : "text-ink-2")} title={`Priorität: ${PRIORITY_LABEL[priority]}`}>
      <span className="flex items-end gap-px" aria-hidden>
        {[1, 2, 3, 4].map((i) => (
          <span key={i} className={cn("w-[3px] rounded-[1px]", i <= level ? color : "bg-line-strong")} style={{ height: 3 + i * 2 }} />
        ))}
      </span>
      {withLabel ? PRIORITY_LABEL[priority] : <span className="sr-only">{PRIORITY_LABEL[priority]}</span>}
    </span>
  );
}

export function SlaBadge({ sla, compact }: { sla: { state: SlaState; nextDueAt: string | null; kind: "firstResponse" | "resolution" | null }; compact?: boolean }) {
  if (sla.state === "none" || !sla.nextDueAt) return compact ? <span className="text-ink-3">–</span> : null;
  const kind = sla.kind === "firstResponse" ? "Reaktion" : "Lösung";
  if (sla.state === "met") return compact ? <span className="text-ink-3">eingehalten</span> : <span className={cn(pill, "bg-ok-soft text-ok")}>SLA eingehalten</span>;
  if (sla.state === "paused") {
    return (
      <span className={cn(pill, "bg-surface-2 text-ink-2")} title="Die Lösungsfrist ruht, solange auf den Kunden gewartet wird oder das Ticket zurückgestellt ist.">
        <CirclePause className="size-3" /> pausiert
      </span>
    );
  }
  const due = formatDue(sla.nextDueAt, new Date(), compact);
  if (sla.state === "breached") {
    return (
      <span className={cn(pill, "bg-danger-soft text-danger")} title={`${kind}sfrist überschritten`}>
        <TriangleAlert className="size-3" /> {compact ? due : `${kind} ${due}`}
      </span>
    );
  }
  return (
    <span className={cn(pill, sla.state === "atRisk" ? "bg-warn-soft text-warn" : "text-ink-2")} title={`${kind}sfrist`}>
      {sla.state === "atRisk" ? <AlarmClock className="size-3" /> : null}
      {compact ? due : `${kind} ${due}`}
    </span>
  );
}

const BILLING_STYLE: Record<BillingStatus, string> = {
  NO_TIME: "text-ink-3",
  NOT_BILLABLE: "text-ink-3",
  OPEN: "bg-warn-soft text-warn",
  APPROVED: "bg-accent-soft text-accent",
  EXPORTED: "bg-ok-soft text-ok",
};

export function BillingBadge({ status }: { status: BillingStatus }) {
  return <span className={cn(pill, BILLING_STYLE[status])}>{BILLING_LABEL[status]}</span>;
}

const TIME_STATUS_STYLE: Record<TimeEntryStatus, string> = { DRAFT: "bg-surface-2 text-ink-2", APPROVED: "bg-accent-soft text-accent", EXPORTED: "bg-ok-soft text-ok" };

export function TimeStatusBadge({ status }: { status: TimeEntryStatus }) {
  return <span className={cn(pill, TIME_STATUS_STYLE[status])}>{TIME_STATUS_LABEL[status]}</span>;
}

const CATEGORY_DOT: Record<string, string> = {
  slate: "#64748b", blue: "#3b82f6", sky: "#0ea5e9", teal: "#14b8a6", green: "#22c55e", amber: "#f59e0b", orange: "#f97316", red: "#ef4444", pink: "#ec4899", violet: "#8b5cf6",
};

export function CategoryLabel({ category }: { category: { name: string; color: string } | null }) {
  if (!category) return <span className="text-ink-3">–</span>;
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span className="size-2 rounded-full" style={{ background: CATEGORY_DOT[category.color] ?? CATEGORY_DOT.slate }} aria-hidden />
      {category.name}
    </span>
  );
}

export function TagChip({ name, onRemove }: { name: string; onRemove?: () => void }) {
  return (
    <span className="inline-flex h-5 items-center gap-1 rounded border border-line bg-surface-2 px-1.5 text-[11px] text-ink-2">
      {name}
      {onRemove ? (
        <button type="button" onClick={onRemove} className="-mr-0.5 rounded-sm text-ink-3 hover:text-ink" aria-label={`Tag ${name} entfernen`}>
          ×
        </button>
      ) : null}
    </span>
  );
}

/** Kennzeichen „VIP“ (Kunde mit Vorrang – Bedingung „VIP-Kunde“ in Regeln). */
export function VipBadge({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-0.5 rounded bg-warn-soft px-1.5 py-0.5 align-middle text-[11px] font-semibold text-warn", className)} title="VIP-Kunde">
      <Star className="size-3 fill-current" aria-hidden /> VIP
    </span>
  );
}

const SATISFACTION_STYLE: Record<SatisfactionRating, string> = { SATISFIED: "bg-ok-soft text-ok", NEUTRAL: "bg-surface-2 text-ink-2", UNSATISFIED: "bg-danger-soft text-danger" };

/** Bewertung der Zufriedenheitsumfrage (nur intern sichtbar) – Symbol und Text, nie Farbe allein. */
export function SatisfactionBadge({ rating, className }: { rating: SatisfactionRating; className?: string }) {
  return (
    <span className={cn(pill, SATISFACTION_STYLE[rating], className)} data-satisfaction={rating} title={`Bewertung des Kunden: ${SATISFACTION_LABEL[rating]}`}>
      <span aria-hidden>{SATISFACTION_EMOJI[rating]}</span> {SATISFACTION_LABEL[rating]}
    </span>
  );
}
