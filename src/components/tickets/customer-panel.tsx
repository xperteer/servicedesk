"use client";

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

export function QuotaBar({ usage }: { usage: { includedMinutes: number | null; usedMinutes: number; remainingMinutes: number | null; periodStart: string | null; periodEnd: string | null } }) {
  if (usage.includedMinutes == null) return null;
  const ratio = usage.includedMinutes > 0 ? usage.usedMinutes / usage.includedMinutes : 1;
  const over = ratio > 1;
  return (
    <div>
      <div className="mb-1 flex justify-between text-[12px]">
        <span className="text-ink-2">Kontingent</span>
        <span className={cn("tnum", over ? "font-medium text-danger" : "text-ink-2")}>
          {formatMinutes(usage.usedMinutes)} von {formatMinutes(usage.includedMinutes)}
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(ratio * 100))} aria-label="Verbrauch des Supportkontingents">
        <div className={cn("h-full rounded-full", over ? "bg-danger" : ratio > 0.8 ? "bg-warn" : "bg-accent")} style={{ width: `${Math.min(100, ratio * 100)}%` }} />
      </div>
      {usage.periodStart && usage.periodEnd && new Date(usage.periodEnd).getUTCFullYear() < 9000 ? (
        <p className="mt-1 text-[11px] text-ink-3">
          Periode {formatDate(usage.periodStart)} bis {formatDate(new Date(new Date(usage.periodEnd).getTime() - 86_400_000))}
        </p>
      ) : null}
    </div>
  );
}

/** Rechte Spalte: Kontext zum Kunden – Ansprechpartner, Vertrag und Kontingent, Systemlandschaft, weitere offene Tickets. */
export function CustomerPanel({ ticket }: { ticket: TicketDto }) {
  const org = useOrganization(ticket.organization.id);
  const others = useTickets({ filter: { organizationId: [ticket.organization.id], status: ACTIVE_STATUSES }, sort: "updatedAt", dir: "desc", page: 1, pageSize: 8 });
  const contract = org.data?.contracts.find((c) => c.id === ticket.contract?.id);
  const otherTickets = others.data?.items.filter((t) => t.id !== ticket.id).slice(0, 6) ?? [];

  return (
    <div className="space-y-5 px-4 py-3.5">
      <section aria-labelledby="customer-title">
        <h2 id="customer-title" className="mb-2 font-semibold">
          Kunde
        </h2>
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
  );
}
