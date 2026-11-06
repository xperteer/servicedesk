"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Clock, Download, FileSpreadsheet, Undo2 } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import * as React from "react";
import { toast } from "sonner";
import { TimeStatusBadge } from "@/components/common/badges";
import { Picker } from "@/components/common/picker";
import { Button } from "@/components/ui/button";
import { Checkbox, Input, Label, NativeSelect } from "@/components/ui/input";
import { EmptyState, ErrorNote, Skeleton } from "@/components/ui/misc";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/overlays";
import type { TimeEntryStatus } from "@/generated/prisma/enums";
import { apiFetch } from "@/lib/client/api";
import { invalidateTime, showError, useCan, useMeta, useTimeEntries } from "@/lib/client/queries";
import { formatDate, formatDateTime, formatMinutes, formatMoney, localDayKey } from "@/lib/format";
import { TIME_STATUS_LABEL } from "@/lib/labels";
import { cn, type Serialized } from "@/lib/utils";
import type { TimeEntryFilter } from "@/modules/time/schemas";
import type { ExportBatchItem } from "@/modules/time/service";
import { RemoteConnectionsTab } from "./remote-connections";

function monthRange(offset: number): { from: string; to: string } {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth() + offset, 1);
  const end = new Date(now.getFullYear(), now.getMonth() + offset + 1, 0);
  return { from: localDayKey(start), to: localDayKey(end) };
}

function ExportDialog({ open, onOpenChange, filter }: { open: boolean; onOpenChange: (o: boolean) => void; filter: TimeEntryFilter }) {
  const qc = useQueryClient();
  const run = useMutation({
    mutationFn: () => apiFetch<{ id: string; number: number; entryCount: number; totalAmountCents: number }>("/api/v1/exports", { method: "POST", body: { from: filter.from, to: filter.to, organizationId: filter.organizationId } }),
    onSuccess: (batch) => {
      invalidateTime(qc);
      toast.success(`Export ${batch.number} erstellt: ${batch.entryCount} Buchungen, ${formatMoney(batch.totalAmountCents)}`);
      onOpenChange(false);
      // Löst den Datei-Download aus (keine Seitennavigation).
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign(`/api/v1/exports/${batch.id}`);
    },
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Abrechnungsexport erstellen" description="Exportiert alle freigegebenen, abrechenbaren Buchungen als CSV-Datei.">
        <ul className="list-disc space-y-1 pl-5 text-ink-2">
          <li>
            Zeitraum: {filter.from || filter.to ? `${filter.from ? formatDate(filter.from) : "Anfang"} bis ${filter.to ? formatDate(filter.to) : "heute"}` : "alle Buchungen"}
            {filter.organizationId?.length ? `, ${filter.organizationId.length} ausgewählte(r) Kunde(n)` : ", alle Kunden"}
          </li>
          <li>Entwürfe und nicht abrechenbare Buchungen bleiben unberührt.</li>
          <li>Exportierte Buchungen sind danach gesperrt und können nicht mehr geändert werden.</li>
        </ul>
        <ErrorNote error={run.error} className="mt-3" />
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Abbrechen</Button>
          <Button variant="primary" disabled={run.isPending} onClick={() => run.mutate()}>
            <FileSpreadsheet /> Export erstellen
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ExportBatches() {
  const batches = useQuery({ queryKey: ["exports"], queryFn: () => apiFetch<Serialized<ExportBatchItem>[]>("/api/v1/exports") });
  if (batches.isLoading) return <Skeleton className="m-4 h-24" />;
  if (!batches.data?.length) return <EmptyState icon={<FileSpreadsheet />} title="Noch keine Exporte" hint="Erstellen Sie im Reiter „Buchungen“ einen Abrechnungsexport aus freigegebenen Buchungen." />;
  return (
    <table className="w-full border-collapse text-left">
      <thead className="sticky top-0 bg-surface shadow-[inset_0_-1px_0_var(--line)]">
        <tr className="h-8 text-[12px] text-ink-3">
          <th className="w-20 pl-4 font-medium">Nr.</th>
          <th className="font-medium">Erstellt</th>
          <th className="font-medium">Von</th>
          <th className="text-right font-medium">Buchungen</th>
          <th className="text-right font-medium">Abrechenbar</th>
          <th className="text-right font-medium">Betrag</th>
          <th className="hidden pl-6 font-medium lg:table-cell">Prüfsumme (SHA-256)</th>
          <th className="w-28 pr-4" />
        </tr>
      </thead>
      <tbody>
        {batches.data.map((b) => (
          <tr key={b.id} className="h-10 border-b border-line">
            <td className="tnum pl-4 font-medium">{b.number}</td>
            <td>{formatDateTime(b.createdAt)}</td>
            <td className="text-ink-2">{b.createdBy?.name ?? "–"}</td>
            <td className="tnum text-right">{b.entryCount}</td>
            <td className="tnum text-right">{formatMinutes(b.totalBillableMinutes)}</td>
            <td className="tnum text-right font-medium">{formatMoney(b.totalAmountCents)}</td>
            <td className="hidden pl-6 font-mono text-[11px] text-ink-3 lg:table-cell" title={b.csvSha256}>{b.csvSha256.slice(0, 16)}…</td>
            <td className="pr-4 text-right">
              <a href={`/api/v1/exports/${b.id}`} className="inline-flex items-center gap-1 font-medium text-accent hover:underline">
                <Download className="size-3.5" /> CSV
              </a>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Zeiterfassung: alle Buchungen mit Filtern, Freigabe und Abrechnungsexport. */
export function TimeScreen() {
  const qc = useQueryClient();
  const meta = useMeta();
  const canExport = useCan("time.export");
  // ?tab=remote (Link aus dem Ticket): direkt zu den Fernwartungen ohne Buchung.
  const params = useSearchParams();
  const [tab, setTab] = React.useState<"entries" | "exports" | "remote">(params.get("tab") === "remote" ? "remote" : "entries");
  const [filter, setFilter] = React.useState<TimeEntryFilter>(() => monthRange(0));
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [exportOpen, setExportOpen] = React.useState(false);
  const entries = useTimeEntries({ filter, pageSize: 500 }, tab === "entries");
  const items = entries.data?.items ?? [];

  const approval = useMutation({
    mutationFn: (approve: boolean) => apiFetch<{ changed: number }>("/api/v1/time-entries/approval", { method: "POST", body: { ids: [...selected], approve } }),
    onSuccess: (result, approve) => {
      invalidateTime(qc);
      setSelected(new Set());
      toast.success(approve ? `${result.changed} Buchung(en) freigegeben` : `Freigabe für ${result.changed} Buchung(en) zurückgenommen`);
    },
    onError: showError,
  });

  const selectable = items.filter((e) => e.canApprove);
  const allSelected = selectable.length > 0 && selectable.every((e) => selected.has(e.id));
  const set = (patch: Partial<TimeEntryFilter>) => {
    setFilter((f) => ({ ...f, ...patch }));
    setSelected(new Set()); // Auswahl gilt nur für die angezeigte Liste
  };
  const preset = (offset: number) => set(monthRange(offset));
  const totals = entries.data?.totals;

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-4 border-b border-line bg-surface px-4">
        <h1 className="py-2 text-[15px] font-semibold">Zeiterfassung</h1>
        <div role="tablist" aria-label="Bereich" className="flex self-stretch">
          {([["entries", "Buchungen"], ["remote", "Fernwartungen"], ...(canExport ? [["exports", "Exporte"]] : [])] as [typeof tab, string][]).map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)} className={cn("px-3 text-ink-2 hover:text-ink", tab === key && "font-medium text-ink shadow-[inset_0_-2px_0_var(--accent)]")}>
              {label}
            </button>
          ))}
        </div>
        {tab === "entries" && canExport ? (
          <Button size="sm" className="ml-auto shrink-0" onClick={() => setExportOpen(true)} aria-label="Abrechnungsexport">
            <FileSpreadsheet /> <span className="max-sm:hidden">Abrechnungsexport</span>
          </Button>
        ) : null}
      </div>

      {tab === "remote" ? (
        <div className="min-h-0 flex-1">
          <RemoteConnectionsTab />
        </div>
      ) : tab === "exports" ? (
        <div className="scroll-thin min-h-0 flex-1 overflow-auto bg-surface">
          <ExportBatches />
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-2 border-b border-line bg-surface px-4 py-2">
            <div>
              <Label htmlFor="time-from">Von</Label>
              <Input id="time-from" type="date" value={filter.from ?? ""} onChange={(e) => set({ from: e.target.value || undefined })} className="h-7 w-36 text-[12px]" />
            </div>
            <div>
              <Label htmlFor="time-to">Bis</Label>
              <Input id="time-to" type="date" value={filter.to ?? ""} onChange={(e) => set({ to: e.target.value || undefined })} className="h-7 w-36 text-[12px]" />
            </div>
            <div className="flex gap-1">
              <Button size="sm" variant="ghost" onClick={() => preset(0)}>Dieser Monat</Button>
              <Button size="sm" variant="ghost" onClick={() => preset(-1)}>Letzter Monat</Button>
              <Button size="sm" variant="ghost" onClick={() => set({ from: undefined, to: undefined })}>Gesamt</Button>
            </div>
            <div className="w-48">
              <Label>Kunde</Label>
              <Picker multiple label="Kunde filtern" placeholder="Alle Kunden" options={meta.data?.organizations.map((o) => ({ value: o.id, label: o.name })) ?? []} value={filter.organizationId ?? []} onChange={(v) => set({ organizationId: v.length ? v : undefined })} className="h-7 text-[12px]" />
            </div>
            <div className="w-44">
              <Label>Mitarbeiter</Label>
              <Picker multiple label="Mitarbeiter filtern" placeholder="Alle Mitarbeiter" options={meta.data?.users.map((u) => ({ value: u.id, label: u.name })) ?? []} value={filter.userId ?? []} onChange={(v) => set({ userId: v.length ? v : undefined })} className="h-7 text-[12px]" />
            </div>
            <div className="w-40">
              <Label>Status</Label>
              <Picker multiple label="Status filtern" placeholder="Alle Status" options={(Object.keys(TIME_STATUS_LABEL) as TimeEntryStatus[]).map((s) => ({ value: s, label: TIME_STATUS_LABEL[s] }))} value={filter.status ?? []} onChange={(v) => set({ status: v.length ? (v as TimeEntryStatus[]) : undefined })} className="h-7 text-[12px]" />
            </div>
            <div>
              <Label htmlFor="time-billable">Abrechenbar</Label>
              <NativeSelect id="time-billable" value={filter.billable === undefined ? "" : String(filter.billable)} onChange={(e) => set({ billable: e.target.value === "" ? undefined : e.target.value === "true" })} className="h-7 w-32 text-[12px]">
                <option value="">Alle</option>
                <option value="true">Ja</option>
                <option value="false">Nein</option>
              </NativeSelect>
            </div>
          </div>

          {selected.size > 0 ? (
            <div role="toolbar" aria-label="Aktionen für ausgewählte Buchungen" className="flex items-center gap-2 border-b border-accent/30 bg-accent-soft px-4 py-1.5">
              <span className="font-medium text-accent">{selected.size} ausgewählt</span>
              <Button size="sm" onClick={() => approval.mutate(true)} disabled={approval.isPending}>
                <Check /> Freigeben
              </Button>
              <Button size="sm" onClick={() => approval.mutate(false)} disabled={approval.isPending}>
                <Undo2 /> Freigabe zurücknehmen
              </Button>
            </div>
          ) : null}

          <div className="scroll-thin min-h-0 flex-1 overflow-auto bg-surface">
            <ErrorNote error={entries.error} className="m-3" />
            {entries.data && entries.data.total > items.length ? (
              <p className="border-b border-line bg-warn-soft px-4 py-1.5 text-[12px] text-warn">
                Angezeigt werden die neuesten {items.length} von {entries.data.total} Buchungen; die Summen gelten für alle. Zeitraum oder Filter eingrenzen, um die übrigen zu sehen.
              </p>
            ) : null}
            {/* Mindestbreite mit horizontalem Scrollen: auf schmalen Bildschirmen bleiben Beträge und Status lesbar. */}
            <table className="w-full min-w-[640px] border-collapse text-left">
              <thead className="sticky top-0 z-10 bg-surface shadow-[inset_0_-1px_0_var(--line)]">
                <tr className="h-8 text-[12px] text-ink-3">
                  <th className="w-9 pl-4">
                    <Checkbox checked={allSelected} disabled={selectable.length === 0} onChange={() => setSelected(allSelected ? new Set() : new Set(selectable.map((e) => e.id)))} aria-label="Alle Buchungen auswählen" />
                  </th>
                  <th className="w-24 font-medium">Datum</th>
                  <th className="font-medium">Kunde und Ticket</th>
                  <th className="hidden font-medium lg:table-cell">Tätigkeit</th>
                  <th className="hidden w-32 font-medium md:table-cell">Mitarbeiter</th>
                  <th className="hidden w-32 font-medium xl:table-cell">Leistungsart</th>
                  <th className="w-20 text-right font-medium">Dauer</th>
                  <th className="w-24 text-right font-medium">Abrechenbar</th>
                  <th className="w-24 text-right font-medium">Betrag</th>
                  <th className="w-28 pr-4 pl-4 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {entries.isLoading
                  ? Array.from({ length: 8 }, (_, i) => (
                      <tr key={i} className="h-10 border-b border-line">
                        <td colSpan={10} className="px-4">
                          <Skeleton className="h-4" />
                        </td>
                      </tr>
                    ))
                  : items.map((e) => (
                      <tr key={e.id} className={cn("border-b border-line align-top", selected.has(e.id) && "bg-accent-soft/60")}>
                        <td className="py-2 pl-4">
                          <Checkbox
                            checked={selected.has(e.id)}
                            disabled={!e.canApprove}
                            onChange={() =>
                              setSelected((prev) => {
                                const next = new Set(prev);
                                if (next.has(e.id)) next.delete(e.id);
                                else next.add(e.id);
                                return next;
                              })
                            }
                            aria-label={`Buchung vom ${formatDate(e.workDate)} auswählen`}
                          />
                        </td>
                        <td className="tnum py-2 text-ink-2">{formatDate(e.workDate)}</td>
                        <td className="max-w-0 py-2 pr-3">
                          <div className="truncate">{e.organization.name}</div>
                          <Link href={`/tickets/${e.ticket.number}`} className="block truncate text-[12px] text-ink-3 hover:text-accent">
                            #{e.ticket.number} {e.ticket.subject}
                          </Link>
                          <div className="truncate text-[12px] text-ink-2 lg:hidden">{e.description}</div>
                        </td>
                        <td className="hidden max-w-0 py-2 pr-3 text-ink-2 lg:table-cell">
                          <div className="line-clamp-2">{e.description}</div>
                        </td>
                        <td className="hidden py-2 text-ink-2 md:table-cell">{e.user.name}</td>
                        <td className="hidden py-2 text-ink-2 xl:table-cell">{e.serviceType.name}</td>
                        <td className="tnum py-2 text-right">{formatMinutes(e.durationMinutes)}</td>
                        <td className={cn("tnum py-2 text-right", !e.billable && "text-ink-3")}>{e.billable ? formatMinutes(e.billableMinutes) : "nein"}</td>
                        <td className={cn("tnum py-2 text-right", !e.billable && "text-ink-3")}>{e.billable ? formatMoney(e.amountCents) : "–"}</td>
                        <td className="py-2 pr-4 pl-4">
                          <TimeStatusBadge status={e.status} />
                          {e.exportBatch ? <div className="mt-0.5 text-[11px] text-ink-3">Export {e.exportBatch.number}</div> : null}
                        </td>
                      </tr>
                    ))}
              </tbody>
              {totals && items.length > 0 ? (
                <tfoot className="sticky bottom-0 bg-surface shadow-[inset_0_1px_0_var(--line-strong)]">
                  <tr className="h-9 font-medium">
                    <td />
                    <td colSpan={2} className="text-ink-2">
                      Summe ({entries.data?.total} Buchungen)
                    </td>
                    <td className="hidden lg:table-cell" />
                    <td className="hidden md:table-cell" />
                    <td className="hidden xl:table-cell" />
                    <td className="tnum text-right">{formatMinutes(totals.durationMinutes)}</td>
                    <td className="tnum text-right">{formatMinutes(totals.billableMinutes)}</td>
                    <td className="tnum text-right">{formatMoney(totals.amountCents)}</td>
                    <td />
                  </tr>
                </tfoot>
              ) : null}
            </table>
            {entries.isSuccess && items.length === 0 ? <EmptyState icon={<Clock />} title="Keine Buchungen für diese Filter" hint="Zeiten buchen Sie direkt im Ticket – per Timer oder manuell." /> : null}
          </div>
        </>
      )}
      <ExportDialog open={exportOpen} onOpenChange={setExportOpen} filter={filter} />
    </div>
  );
}
