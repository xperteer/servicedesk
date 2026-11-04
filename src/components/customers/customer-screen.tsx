"use client";

import { ChevronLeft, Eye, Globe, Mail, MapPin, Pencil, Phone, Plus, Star } from "lucide-react";
import Link from "next/link";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as React from "react";
import { toast } from "sonner";
import { PriorityMark, StatusBadge, VipBadge } from "@/components/common/badges";
import { OrgLogo } from "@/components/common/org-logo";
import { CustomerMonitoringSection } from "@/components/monitoring/monitoring-screen";
import { DiagnosisView, VaultLinksManager } from "./steckbrief";
import { QuotaBar } from "@/components/tickets/customer-panel";
import { Button } from "@/components/ui/button";
import { EmptyState, Skeleton } from "@/components/ui/misc";
import type { TicketStatus } from "@/generated/prisma/enums";
import { ApiError, apiFetch } from "@/lib/client/api";
import { showError, useCan, useMeta, useOrganization, useTickets, useViews, type OrganizationDto } from "@/lib/client/queries";
import { useConfirm } from "@/components/ui/confirm";
import { formatDate, formatMinutes, formatMoney, formatRelative } from "@/lib/format";
import { ACTIVE_STATUSES, CONTRACT_STATUS_LABEL, QUOTA_PERIOD_LABEL, ROUNDING_LABEL, STATUS_LABEL, STATUS_ORDER } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { AiPolicyPanel } from "./ai-policy-panel";
import { ContactDialog, ContractDialog, invalidateCustomers, OrganizationDialog } from "./customer-dialogs";
import { LogoPanel } from "./logo-panel";
import { SignaturePanel } from "./signature-panel";

/** Schalter „VIP-Kunde“ auf der Kundenseite – protokolliert wie jede Änderung am Kunden. */
function VipToggle({ organizationId, isVip }: { organizationId: string; isVip: boolean }) {
  const qc = useQueryClient();
  const toggle = useMutation({
    mutationFn: () => apiFetch(`/api/v1/organizations/${organizationId}`, { method: "PATCH", body: { isVip: !isVip } }),
    onSuccess: () => {
      invalidateCustomers(qc);
      toast.success(isVip ? "VIP-Kennzeichen entfernt" : "Als VIP-Kunde gekennzeichnet");
    },
    onError: showError,
  });
  return (
    <Button aria-pressed={isVip} disabled={toggle.isPending} onClick={() => toggle.mutate()} title={isVip ? "VIP-Kennzeichen entfernen" : "Als VIP-Kunde kennzeichnen (Bedingung in Regeln)"}>
      <Star className={cn(isVip && "fill-current text-warn")} /> {isVip ? "VIP-Kunde" : "Als VIP kennzeichnen"}
    </Button>
  );
}

/** „Einladen“ bzw. „Erneut einladen“: E-Mail mit Adresse des Portals und Anmeldelink (7 Tage gültig). */
function PortalInviteButton({ contact }: { contact: { id: string; name: string; email: string | null; portalInvitedAt: string | null; portalLastLoginAt: string | null } }) {
  const available = useMeta().data?.invitationsAvailable ?? false;
  const qc = useQueryClient();
  const confirm = useConfirm();
  const invite = useMutation({
    mutationFn: () => apiFetch(`/api/v1/contacts/${contact.id}/portal-invite`, { method: "POST" }),
    onSuccess: () => {
      toast.success(`Einladung an ${contact.email} gesendet`);
      invalidateCustomers(qc);
    },
    onError: showError,
  });
  if (!available) return null;
  const label = contact.portalInvitedAt || contact.portalLastLoginAt ? "Erneut einladen" : "Einladen";
  return (
    <button
      type="button"
      disabled={invite.isPending}
      className="inline-flex items-center gap-1 text-accent hover:underline disabled:opacity-60"
      aria-label={`${label}: ${contact.name}`}
      onClick={async () => {
        if (await confirm({ title: `${contact.name} zum Kundenportal einladen?`, description: `E-Mail an ${contact.email} mit der Adresse des Portals und einem persönlichen Anmeldelink (7 Tage gültig, einmal verwendbar).`, confirmLabel: "Einladung senden" })) invite.mutate();
      }}
    >
      <Mail className="size-3.5" aria-hidden /> {label}
    </button>
  );
}

function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  const id = React.useId();
  return (
    <section aria-labelledby={id} className="rounded-lg border border-line bg-surface">
      <div className="flex h-11 items-center justify-between border-b border-line px-4">
        <h2 id={id} className="font-semibold">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

type ContactDto = OrganizationDto["contacts"][number];
type ContractDto = OrganizationDto["contracts"][number];

export function CustomerScreen({ id }: { id: string }) {
  const organization = useOrganization(id);
  const canWrite = useCan("customer.write");
  const views = useViews();
  const tickets = useTickets({ filter: { organizationId: [id] }, sort: "updatedAt", dir: "desc", page: 1, pageSize: 8 });
  const [editOpen, setEditOpen] = React.useState(false);
  const [contactDialog, setContactDialog] = React.useState<{ open: boolean; contact?: ContactDto }>({ open: false });
  const [contractDialog, setContractDialog] = React.useState<{ open: boolean; contract?: ContractDto }>({ open: false });

  if (organization.error) {
    const notFound = organization.error instanceof ApiError && organization.error.status === 404;
    return <EmptyState title={notFound ? "Kunde wurde nicht gefunden" : "Der Kunde konnte nicht geladen werden"} hint={notFound ? "Er existiert nicht oder Sie haben keinen Zugriff." : organization.error.message} action={<Button asChildLink href="/customers">Zur Kundenliste</Button>} />;
  }
  const org = organization.data;
  if (!org) {
    return (
      <div className="space-y-3 p-5">
        <Skeleton className="h-7 w-1/3" />
        <Skeleton className="h-40" />
      </div>
    );
  }

  const allView = views.data?.find((v) => v.systemKey === "all");
  const ticketsHref = `/tickets?${allView ? `view=${allView.id}&` : ""}organizationId=${org.id}`;
  const openCount = ACTIVE_STATUSES.reduce((sum, s) => sum + (org.ticketCounts[s] ?? 0), 0);

  return (
    <div className="scroll-thin h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl px-5 py-5">
        <Link href="/customers" className="mb-2 inline-flex items-center gap-1 text-[12px] text-ink-3 hover:text-ink">
          <ChevronLeft className="size-3.5" /> Kunden
        </Link>
        <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <OrgLogo name={org.name} logoUrl={org.logo.url} size={44} />
            <div className="min-w-0">
              <h1 className="text-[20px] leading-tight font-semibold tracking-tight">
                {org.name}
                {!org.isActive ? <span className="ml-2 align-middle text-[12px] font-normal text-ink-3">inaktiv</span> : null}
                {org.isVip ? <VipBadge className="ml-2 align-middle" /> : null}
              </h1>
              <p className="mt-0.5 text-ink-2">
                {org.customerNumber ? `Kundennummer ${org.customerNumber}` : "Ohne Kundennummer"}, Kunde seit {formatDate(org.createdAt)}
              </p>
              {org.lexware ? (
                <p className="mt-0.5 text-[12px] text-ink-3" title="Name, Anschrift und Telefon werden in Lexware Office gepflegt und beim stündlichen Abgleich übernommen.">
                  Aus Lexware Office{org.lexware.customerNumber ? ` (Kunde ${org.lexware.customerNumber})` : ""}
                  {org.lexware.archived ? " – dort archiviert" : ""}
                </p>
              ) : null}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {canWrite ? <VipToggle organizationId={org.id} isVip={org.isVip} /> : null}
            {canWrite ? (
              <Button onClick={() => setEditOpen(true)}>
                <Pencil /> Bearbeiten
              </Button>
            ) : null}
            <Button variant="primary" asChildLink href={`/tickets/new?organizationId=${org.id}`}>
              <Plus /> Neues Ticket
            </Button>
          </div>
        </div>

        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="min-w-0 space-y-5">
            <Section
              title={`Tickets (${openCount} offen)`}
              action={
                <Link href={ticketsHref} className="text-[12px] font-medium text-accent hover:underline">
                  Alle Tickets anzeigen
                </Link>
              }
            >
              <div className="flex flex-wrap gap-x-4 gap-y-1 border-b border-line px-4 py-2 text-[12px] text-ink-2">
                {STATUS_ORDER.map((s: TicketStatus) => (
                  <span key={s}>
                    {STATUS_LABEL[s]} <span className="tnum font-medium text-ink">{org.ticketCounts[s] ?? 0}</span>
                  </span>
                ))}
              </div>
              {tickets.data?.items.length ? (
                <ul>
                  {tickets.data.items.map((t) => (
                    <li key={t.id} className="border-b border-line last:border-b-0">
                      <Link href={`/tickets/${t.number}`} className="flex items-center gap-3 px-4 py-2 hover:bg-surface-2/70">
                        <span className="tnum w-11 shrink-0 text-ink-3">#{t.number}</span>
                        <span className="min-w-0 flex-1 truncate font-medium">{t.subject}</span>
                        <span className="hidden sm:inline">
                          <PriorityMark priority={t.priority} withLabel={false} />
                        </span>
                        <StatusBadge status={t.status} />
                        <span className="hidden w-24 shrink-0 text-right text-[12px] text-ink-3 sm:inline">{formatRelative(t.updatedAt)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="px-4 py-6 text-center text-ink-3">{tickets.isLoading ? "Wird geladen …" : "Für diesen Kunden gibt es noch keine Tickets."}</p>
              )}
            </Section>

            <Section title="Systemdiagnose">
              <DiagnosisView organizationId={org.id} emptyHint />
            </Section>

            {/* Nur sichtbar, wenn für den Kunden ein Monitoring-Agent eingerichtet ist. */}
            <CustomerMonitoringSection
              organizationId={org.id}
              renderSection={({ title, action, children }) => (
                <Section title={title} action={action}>
                  {children}
                </Section>
              )}
            />

            <Section
              title="Ansprechpartner"
              action={
                canWrite ? (
                  <Button variant="ghost" size="sm" onClick={() => setContactDialog({ open: true })}>
                    <Plus /> Ansprechpartner
                  </Button>
                ) : null
              }
            >
              {org.contacts.length === 0 ? (
                <p className="px-4 py-6 text-center text-ink-3">Noch keine Ansprechpartner hinterlegt.</p>
              ) : (
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="h-8 border-b border-line text-[12px] text-ink-3">
                      <th className="pl-4 font-medium">Name</th>
                      <th className="hidden font-medium sm:table-cell">Funktion</th>
                      <th className="font-medium">E-Mail</th>
                      <th className="hidden font-medium md:table-cell">Telefon</th>
                      <th className="w-20" />
                    </tr>
                  </thead>
                  <tbody>
                    {org.contacts.map((c) => (
                      <tr key={c.id} className={cn("h-10 border-b border-line last:border-b-0", !c.isActive && "text-ink-3")}>
                        <td className="pl-4 font-medium">
                          <span className="inline-flex items-center gap-1.5">
                            {c.name}
                            {c.isPrimary ? <Star className="size-3.5 fill-warn text-warn" aria-label="Hauptansprechpartner" /> : null}
                            {!c.isActive ? <span className="text-[12px] font-normal">inaktiv</span> : null}
                            {c.portalAccess ? (
                              <span className="rounded bg-accent-soft px-1.5 py-px text-[11px] font-medium text-accent" title={c.portalSeesAllCompanyTickets ? "Zugang zum Kundenportal – sieht alle Tickets der Firma" : "Zugang zum Kundenportal – sieht eigene Tickets"}>
                                Portal
                              </span>
                            ) : null}
                            {(c.language ?? org.defaultLanguage) === "EN" ? (
                              <span className="rounded bg-surface-2 px-1.5 py-px text-[11px] font-medium text-ink-2" title={c.language ? "Sprache: Englisch (am Ansprechpartner eingestellt)" : "Sprache: Englisch (Standard des Kunden)"}>
                                EN
                              </span>
                            ) : null}
                          </span>
                        </td>
                        <td className="hidden text-ink-2 sm:table-cell">{c.position ?? "–"}</td>
                        <td>{c.email ? <a href={`mailto:${c.email}`} className="text-ink-2 hover:text-accent">{c.email}</a> : "–"}</td>
                        <td className="hidden text-ink-2 md:table-cell">{[c.phone, c.mobile].filter(Boolean).join(", ") || "–"}</td>
                        <td className="pr-2 text-right whitespace-nowrap">
                          <Link
                            href={`/portal-vorschau/${c.id}`}
                            target="_blank"
                            aria-label={`Kundenportal aus Sicht von ${c.name} ansehen`}
                            title="Kundenportal aus Sicht dieses Ansprechpartners ansehen (nur lesend)"
                            className="inline-flex size-7 items-center justify-center rounded-md align-middle text-ink-2 hover:bg-surface-2 hover:text-ink [&_svg]:size-4"
                          >
                            <Eye />
                          </Link>
                          {canWrite ? (
                            <Button variant="ghost" size="icon-sm" onClick={() => setContactDialog({ open: true, contact: c })} aria-label={`${c.name} bearbeiten`}>
                              <Pencil />
                            </Button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Section>

            {org.contacts.some((c) => c.portalAccess) ? (
              <Section title="Kundenportal">
                <ul aria-label="Benutzer des Kundenportals">
                  {org.contacts
                    .filter((c) => c.portalAccess)
                    .map((c) => (
                      <li key={c.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-0.5 border-b border-line px-4 py-2.5 last:border-b-0">
                        <span className={cn("font-medium", !c.isActive && "text-ink-3")}>
                          {c.name}
                          <span className="ml-2 font-normal text-ink-3">{c.email}</span>
                        </span>
                        <span className="flex flex-wrap items-center gap-x-2 text-[12px] text-ink-3">
                          <span>
                            {c.portalSeesAllCompanyTickets ? "alle Tickets der Firma" : "eigene Tickets"} ·{" "}
                            {c.portalLastLoginAt ? `zuletzt angemeldet ${formatRelative(c.portalLastLoginAt)}` : c.portalInvitedAt ? `eingeladen ${formatRelative(c.portalInvitedAt)}` : "noch nicht angemeldet"}
                            {!c.isActive ? " · inaktiv (kein Zugang)" : null}
                          </span>
                          <Link href={`/portal-vorschau/${c.id}`} target="_blank" className="font-medium text-accent hover:underline">
                            Vorschau
                          </Link>
                          {canWrite && c.isActive && c.email ? <PortalInviteButton contact={c} /> : null}
                        </span>
                      </li>
                    ))}
                </ul>
              </Section>
            ) : null}

            <Section
              title="Supportverträge"
              action={
                org.canEditContracts ? (
                  <Button variant="ghost" size="sm" onClick={() => setContractDialog({ open: true })}>
                    <Plus /> Vertrag
                  </Button>
                ) : null
              }
            >
              {org.contracts.length === 0 ? (
                <p className="px-4 py-6 text-center text-ink-3">Kein Vertrag hinterlegt. Zeiten werden zum Standardsatz der Leistungsart abgerechnet.</p>
              ) : (
                <ul>
                  {org.contracts.map((c) => (
                    <li key={c.id} className="border-b border-line px-4 py-3 last:border-b-0">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-medium">
                            {c.name}
                            {c.isDefault ? <span className="ml-2 rounded bg-accent-soft px-1.5 py-0.5 text-[11px] font-medium text-accent">Standard</span> : null}
                            {c.status === "ENDED" ? (
                              <span className="ml-2 text-[12px] font-normal text-ink-3">{CONTRACT_STATUS_LABEL[c.status]}</span>
                            ) : !c.isCurrent ? (
                              <span className="ml-2 rounded bg-warn-soft px-1.5 py-0.5 text-[11px] font-medium text-warn">außerhalb der Laufzeit – für neue Tickets nicht wählbar</span>
                            ) : null}
                          </p>
                          <p className="text-[12px] text-ink-3">
                            {c.contractNumber ? `${c.contractNumber}, ` : ""}gültig ab {formatDate(c.validFrom)}
                            {c.validTo ? ` bis ${formatDate(c.validTo)}` : ""}
                            {c.slaPolicy ? `, SLA ${c.slaPolicy.name}` : ""}
                          </p>
                        </div>
                        {org.canEditContracts ? (
                          <Button variant="ghost" size="icon-sm" onClick={() => setContractDialog({ open: true, contract: c })} aria-label={`Vertrag ${c.name} bearbeiten`}>
                            <Pencil />
                          </Button>
                        ) : null}
                      </div>
                      <dl className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1 text-[12px] sm:grid-cols-4">
                        <div>
                          <dt className="text-ink-3">Stundensatz</dt>
                          <dd className="tnum">{formatMoney(c.hourlyRateCents)}</dd>
                        </div>
                        <div>
                          <dt className="text-ink-3">Kontingent</dt>
                          <dd className="tnum">{c.includedMinutes != null ? `${formatMinutes(c.includedMinutes)} ${QUOTA_PERIOD_LABEL[c.quotaPeriod]}` : "nach Aufwand"}</dd>
                        </div>
                        <div>
                          <dt className="text-ink-3">Rundung</dt>
                          <dd>{c.roundingMode === "NONE" ? ROUNDING_LABEL.NONE : `${ROUNDING_LABEL[c.roundingMode]}, ${c.roundingIncrementMinutes} Min.`}</dd>
                        </div>
                        <div>
                          <dt className="text-ink-3">Abweichende Sätze</dt>
                          <dd>{c.rates.length ? c.rates.map((r) => `${r.serviceTypeName} ${formatMoney(r.hourlyRateCents)}`).join(", ") : "keine"}</dd>
                        </div>
                      </dl>
                      {c.usage.includedMinutes != null ? (
                        <div className="mt-2.5 max-w-sm">
                          <QuotaBar usage={c.usage} />
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </div>

          <aside className="space-y-5">
            <Section title="Stammdaten">
              <div className="space-y-2 px-4 py-3">
                {org.address ? (
                  <p className="flex gap-2">
                    <MapPin className="mt-0.5 size-3.5 shrink-0 text-ink-3" /> <span className="whitespace-pre-line">{org.address}</span>
                  </p>
                ) : null}
                {org.phone ? (
                  <p className="flex gap-2">
                    <Phone className="mt-0.5 size-3.5 shrink-0 text-ink-3" /> {org.phone}
                  </p>
                ) : null}
                {org.website ? (
                  <p className="flex gap-2">
                    <Globe className="mt-0.5 size-3.5 shrink-0 text-ink-3" /> {org.website}
                  </p>
                ) : null}
                {org.domains.length ? <p className="text-[12px] text-ink-3">E-Mail-Domains: {org.domains.join(", ")}</p> : null}
                {org.defaultHourlyRateCents != null ? <p className="text-[12px] text-ink-3">Standard-Stundensatz {formatMoney(org.defaultHourlyRateCents)}</p> : null}
                {!org.address && !org.phone && !org.website ? <p className="text-ink-3">Keine Kontaktdaten hinterlegt.</p> : null}
              </div>
            </Section>
            <Section title="KI-Verarbeitung">
              <AiPolicyPanel organization={org} />
            </Section>
            <Section title="Logo">
              <LogoPanel organization={org} canWrite={canWrite} />
            </Section>
            <Section title="Signatur">
              <SignaturePanel organization={org} canWrite={canWrite} />
            </Section>
            <Section title="Zugangsdaten (Keeper)">
              <VaultLinksManager organizationId={org.id} />
            </Section>
            <Section title="Systemlandschaft">
              <p className={cn("px-4 py-3 whitespace-pre-line", !org.technicalNotes && "text-ink-3")}>{org.technicalNotes ?? "Noch nichts hinterlegt. Hier gehören SAP-Version, Datenbank, Schnittstellen und Zugangswege hin."}</p>
            </Section>
            {org.notes ? (
              <Section title="Notizen">
                <p className="px-4 py-3 whitespace-pre-line text-ink-2">{org.notes}</p>
              </Section>
            ) : null}
          </aside>
        </div>
      </div>

      <OrganizationDialog open={editOpen} onOpenChange={setEditOpen} organization={org} />
      <ContactDialog open={contactDialog.open} onOpenChange={(open) => setContactDialog((d) => ({ ...d, open }))} organizationId={org.id} contact={contactDialog.contact} defaultLanguage={org.defaultLanguage} />
      <ContractDialog open={contractDialog.open} onOpenChange={(open) => setContractDialog((d) => ({ ...d, open }))} organizationId={org.id} contract={contractDialog.contract} />
    </div>
  );
}
