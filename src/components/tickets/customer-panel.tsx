"use client";

import { PanelToggle, useSidebarOpen } from "./sidebar-state";
import { Mail, Phone } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { StatusBadge, VipBadge } from "@/components/common/badges";
import { OrgLogo } from "@/components/common/org-logo";
import { Avatar } from "@/components/ui/misc";
import { useOrganization, useTickets, type TicketDto } from "@/lib/client/queries";
import { formatDate, formatMinutes, formatMoney, formatRelative } from "@/lib/format";
import { ACTIVE_STATUSES, QUOTA_PERIOD_LABEL } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { DiagnosisView, VaultLinkButtons } from "@/components/customers/steckbrief";
import { useOrganizationDiagnosis } from "@/lib/client/monitoring";
import { useVaultLinks } from "@/lib/client/vault";

/**
 * Verbrauch des Supportkontingents in der laufenden Periode: verbraucht/verbleibend, Markierung bei 80 %, Zustand
 * zusätzlich als Text („fast verbraucht“, „aufgebraucht“). Gezählt werden alle abrechenbaren Buchungen des Vertrags
 * (auch Entwürfe) – wie im Abrechnungsexport.
 */
export function QuotaBar({ usage }: { usage: { includedMinutes: number | null; usedMinutes: number; remainingMinutes: number | null; periodStart: string | null; periodEnd: string | null } }) {
  if (usage.includedMinutes == null) return null;
  const ratio = usage.includedMinutes > 0 ? usage.usedMinutes / usage.includedMinutes : 1;
  const state = ratio >= 1 ? "exhausted" : ratio >= 0.8 ? "warning" : "ok";
  const remaining = usage.remainingMinutes ?? usage.includedMinutes - usage.usedMinutes;
  return (
    <div data-quota-bar={state}>
      <div className="mb-1 flex items-baseline justify-between gap-2 text-[12px]">
        <span className="text-ink-2">
          Kontingent
          {state !== "ok" ? <span className={cn("ml-1.5 font-medium", state === "exhausted" ? "text-danger" : "text-warn")}>{state === "exhausted" ? "aufgebraucht" : "fast verbraucht"}</span> : null}
        </span>
        <span className="tnum text-ink-2">
          <span className={cn("font-medium", state === "exhausted" ? "text-danger" : "text-ink")}>{formatMinutes(usage.usedMinutes)}</span> von {formatMinutes(usage.includedMinutes)}
        </span>
      </div>
      <div className="relative h-2 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(ratio * 100))} aria-valuetext={`${Math.round(ratio * 100)} % verbraucht`} aria-label="Verbrauch des Supportkontingents">
        <div className={cn("h-full rounded-full", state === "exhausted" ? "bg-danger" : state === "warning" ? "bg-warn" : "bg-accent")} style={{ width: `${Math.min(100, ratio * 100)}%` }} />
        <span className="absolute inset-y-0 left-[80%] w-px bg-surface" aria-hidden title="80 %" />
      </div>
      <p className="mt-1 flex flex-wrap justify-between gap-x-2 text-[11px] text-ink-3 tnum">
        <span>{remaining >= 0 ? `verbleibend ${formatMinutes(remaining)}` : `${formatMinutes(-remaining)} über dem Kontingent`}</span>
        {usage.periodStart && usage.periodEnd && new Date(usage.periodEnd).getUTCFullYear() < 9000 ? <span>Periode {formatDate(usage.periodStart)} bis {formatDate(new Date(new Date(usage.periodEnd).getTime() - 86_400_000))}</span> : null}
      </p>
    </div>
  );
}

/** Rechte Spalte: Kontext zum Kunden – Ansprechpartner, Vertrag und Kontingent, Systemlandschaft, weitere offene Tickets. */
function SteckbriefSection({ ticket }: { ticket: TicketDto }) {
  const links = useVaultLinks(ticket.organization.id);
  const diagnosis = useOrganizationDiagnosis(ticket.organization.id);
  if (!links.data?.links.length && !diagnosis.data?.agents.length) return null;
  return (
    <section aria-labelledby="steckbrief-title" className="space-y-2.5">
      <h2 id="steckbrief-title" className="font-semibold">
        Steckbrief
      </h2>
      <VaultLinkButtons organizationId={ticket.organization.id} ticketId={ticket.id} />
      <DiagnosisView organizationId={ticket.organization.id} compact />
    </section>
  );
}

export function CustomerPanel({ ticket }: { ticket: TicketDto }) {
  const org = useOrganization(ticket.organization.id);
  const [open, setOpen] = useSidebarOpen("kunde");
  // Eingeklappt keine Liste der weiteren Tickets (sie würde sonst alle 45 s neu geladen).
  const others = useTickets({ filter: { organizationId: [ticket.organization.id], status: ACTIVE_STATUSES }, sort: "updatedAt", dir: "desc", page: 1, pageSize: 8 }, open);
  const contract = org.data?.contracts.find((c) => c.id === ticket.contract?.id);
  const otherTickets = others.data?.items.filter((t) => t.id !== ticket.id).slice(0, 6) ?? [];

  return (
    <div className="px-4 py-3.5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 id="customer-title" className="font-semibold">
          Kunde
        </h2>
        <PanelToggle open={open} onToggle={() => setOpen(!open)} controls="customer-body" label="Kunde" />
      </div>
      <div id="customer-body" hidden={!open} className="space-y-5">
      <section>
        <div className="flex items-center gap-2.5">
          <OrgLogo name={ticket.organization.name} logoUrl={ticket.organization.logoUrl} size={32} />
          <div className="min-w-0">
            <Link href={`/customers/${ticket.organization.id}`} className="font-medium text-accent hover:underline">
              {ticket.organization.name}
            </Link>
            {ticket.organization.customerNumber ? <span className="ml-2 text-[12px] text-ink-3">{ticket.organization.customerNumber}</span> : null}
            {ticket.organization.isVip ? <VipBadge className="ml-2" /> : null}
          </div>
        </div>

        {ticket.contact ? (
          <div className="mt-2.5 flex gap-2.5">
            <Avatar name={ticket.contact.name} size={30} />
            <div className="min-w-0">
              <p className="font-medium">{ticket.contact.name}</p>
              {ticket.contact.position ? <p className="text-[12px] text-ink-3">{ticket.contact.position}</p> : null}
              {ticket.contact.email ? (
                <a href={`mailto:${ticket.contact.email}`} className="mt-0.5 flex min-w-0 items-center gap-1.5 text-ink-2 hover:text-accent" title={ticket.contact.email}>
                  <Mail className="size-3.5 shrink-0 text-ink-3" /> <span className="truncate">{ticket.contact.email}</span>
                </a>
              ) : null}
              {[ticket.contact.phone, ticket.contact.mobile].filter(Boolean).map((p) => (
                <a key={p} href={`tel:${p!.replace(/[^\d+]/g, "")}`} className="flex items-center gap-1.5 text-ink-2 hover:text-accent">
                  <Phone className="size-3.5 shrink-0 text-ink-3" /> {p}
                </a>
              ))}
            </div>
          </div>
        ) : (
          <p className="mt-1.5 text-[12px] text-ink-3">Kein Ansprechpartner am Ticket hinterlegt.</p>
        )}
      </section>

      {/* Steckbrief: Zugangsdaten (Keeper) und Systemdiagnose – nur, wenn hinterlegt bzw. ein Agent eingerichtet ist. */}
      <SteckbriefSection ticket={ticket} />

      <section aria-labelledby="contract-title">
        <h2 id="contract-title" className="mb-2 font-semibold">
          Supportvertrag
        </h2>
        {ticket.contract ? (
          <div className="space-y-2">
            <p>
              {ticket.contract.name}
              <span className="ml-2 text-[12px] text-ink-3">{formatMoney(ticket.contract.hourlyRateCents)} je Stunde</span>
            </p>
            {contract ? <QuotaBar usage={contract.usage} /> : null}
            <p className="text-[11px] text-ink-3">
              {ticket.contract.includedMinutes != null ? `${formatMinutes(ticket.contract.includedMinutes)} ${QUOTA_PERIOD_LABEL[ticket.contract.quotaPeriod]}` : "Abrechnung nach Aufwand"}
              {ticket.contract.roundingMode === "NONE" ? ", minutengenau" : `, im ${ticket.contract.roundingIncrementMinutes}-Minuten-Takt`}
            </p>
          </div>
        ) : (
          <p className="text-[12px] text-ink-3">Kein Vertrag zugeordnet. Zeiten werden zum Standardsatz der Leistungsart gebucht.</p>
        )}
      </section>

      {ticket.organization.technicalNotes ? (
        <section aria-labelledby="systems-title">
          <h2 id="systems-title" className="mb-1.5 font-semibold">
            Systemlandschaft
          </h2>
          <p className="text-ink-2 whitespace-pre-line">{ticket.organization.technicalNotes}</p>
        </section>
      ) : null}

      <section aria-labelledby="other-tickets-title">
        <h2 id="other-tickets-title" className="mb-1.5 font-semibold">
          Weitere offene Tickets
        </h2>
        {otherTickets.length === 0 ? (
          <p className="text-[12px] text-ink-3">{others.isLoading ? "Wird geladen …" : "Keine weiteren offenen Tickets dieses Kunden."}</p>
        ) : (
          <ul className="space-y-1.5">
            {otherTickets.map((t) => (
              <li key={t.id}>
                <Link href={`/tickets/${t.number}`} className="group block">
                  <span className="flex items-center gap-1.5">
                    <span className="tnum text-[12px] text-ink-3">#{t.number}</span>
                    <StatusBadge status={t.status} />
                    <span className="ml-auto text-[11px] text-ink-3">{formatRelative(t.updatedAt)}</span>
                  </span>
                  <span className="block truncate group-hover:text-accent">{t.subject}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      </div>
    </div>
  );
}
