"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Plus, Repeat, Trash2 } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Checkbox, Field, Input, NativeSelect } from "@/components/ui/input";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import { apiFetch } from "@/lib/client/api";
import { showError } from "@/lib/client/queries";
import { formatDateTime } from "@/lib/format";
import { cn, type Serialized } from "@/lib/utils";
import type { HolidaySettingsView } from "@/modules/tickets/holiday-service";
import { Panel } from "./shared";

type HolidaysDto = Serialized<HolidaySettingsView>;

const SOURCE_LABEL = { federal: "bundesweit", state: "Bundesland", custom: "eigener Tag" } as const;

/** „2026-12-24“ → „Do., 24.12.2026“ (ohne Zeitzone – es ist ein Kalendertag). */
function dayLabel(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(Date.UTC(y!, m! - 1, d!));
  return new Intl.DateTimeFormat("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }).format(date);
}

/**
 * Verwaltung → SLA → Feiertage: gesetzliche Feiertage (bundesweit und je Bundesland) und eigene freie Tage. An diesen
 * Tagen ruht die SLA-Uhr ganztägig (bei Richtlinien mit „Feiertage berücksichtigen“).
 */
export function HolidaysPanel() {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [year, setYear] = React.useState(() => new Date().getFullYear());
  const data = useQuery({ queryKey: ["admin", "holidays", year], queryFn: () => apiFetch<HolidaysDto>("/api/v1/admin/holidays", { query: { year } }) });
  const [form, setForm] = React.useState({ date: "", name: "", recurring: false });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["admin", "holidays"] });

  const saveSettings = useMutation({
    mutationFn: (body: { statutoryEnabled: boolean; state: string | null }) => apiFetch("/api/v1/admin/holidays", { method: "PUT", body }),
    onSuccess: () => {
      refresh();
      toast.success("Feiertage gespeichert – die Fristen offener Tickets werden neu berechnet");
    },
    onError: showError,
  });
  const add = useMutation({
    mutationFn: () => apiFetch("/api/v1/admin/holidays/custom", { method: "POST", body: form }),
    onSuccess: () => {
      setForm({ date: "", name: "", recurring: false });
      refresh();
      toast.success("Freier Tag eingetragen");
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/admin/holidays/custom/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      refresh();
      toast.success("Freier Tag entfernt");
    },
    onError: showError,
  });

  const d = data.data;
  return (
    <Panel
      title="Feiertage"
      description="An Feiertagen ruht die SLA-Uhr ganztägig – für alle Richtlinien mit „Feiertage berücksichtigen“. Änderungen berechnen die Fristen offener Tickets neu."
    >
      <ErrorNote error={data.error} className="m-3" />
      {data.isLoading || !d ? (
        <Skeleton className="m-4 h-24" />
      ) : (
        <div className="grid gap-6 p-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] max-sm:p-3">
          <div className="space-y-4">
            <fieldset className="space-y-2.5">
              <legend className="mb-1 font-semibold">Gesetzliche Feiertage</legend>
              <label className="flex items-center gap-2">
                <Checkbox checked={d.statutoryEnabled} onChange={(e) => saveSettings.mutate({ statutoryEnabled: e.target.checked, state: d.state })} disabled={saveSettings.isPending} />
                Gesetzliche Feiertage berücksichtigen
              </label>
              <Field label="Bundesland" hint="Bundesweite Feiertage gelten immer; das Bundesland ergänzt z. B. Fronleichnam oder den Reformationstag.">
                <NativeSelect aria-label="Bundesland" value={d.state ?? ""} disabled={!d.statutoryEnabled || saveSettings.isPending} onChange={(e) => saveSettings.mutate({ statutoryEnabled: d.statutoryEnabled, state: e.target.value || null })} className="max-w-72">
                  <option value="">Nur bundesweite Feiertage</option>
                  {d.states.map((s) => (
                    <option key={s.code} value={s.code}>
                      {s.name}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            </fieldset>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                add.mutate();
              }}
              className="space-y-2.5"
              aria-label="Eigenen freien Tag eintragen"
            >
              <p className="font-semibold">Eigene freie Tage</p>
              <p className="text-[12px] text-ink-2">Immer ganztägig, z. B. Betriebsurlaub oder Heiligabend und Silvester.</p>
              <div className="flex flex-wrap items-end gap-2">
                <Field label="Datum">
                  <Input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} required className="w-40" />
                </Field>
                <Field label="Bezeichnung" className="min-w-40 flex-1">
                  <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required minLength={2} maxLength={80} placeholder="z. B. Heiligabend" />
                </Field>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex items-center gap-2">
                  <Checkbox checked={form.recurring} onChange={(e) => setForm({ ...form, recurring: e.target.checked })} /> Jedes Jahr
                </label>
                <Button type="submit" size="sm" variant="primary" disabled={add.isPending}>
                  <Plus /> Freien Tag eintragen
                </Button>
              </div>
              <ErrorNote error={add.error} />
            </form>
            {d.custom.length ? (
              <ul className="divide-y divide-line rounded-md border border-line" aria-label="Eigene freie Tage">
                {d.custom.map((c) => (
                  <li key={c.id} className="flex items-center gap-2 px-3 py-1.5">
                    <span className="tnum w-28 shrink-0 text-ink-2">{c.recurring ? c.date.slice(5).split("-").reverse().join(".") + "." : dayLabel(c.date)}</span>
                    <span className="min-w-0 flex-1 truncate">{c.name}</span>
                    {c.recurring ? (
                      <span className="inline-flex shrink-0 items-center gap-1 text-[12px] text-ink-3" title="Gilt jedes Jahr">
                        <Repeat className="size-3" /> jährlich
                      </span>
                    ) : null}
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`${c.name} entfernen`}
                      onClick={async () => {
                        if (await confirm({ title: `„${c.name}“ entfernen?`, description: "Die Fristen offener Tickets werden danach neu berechnet.", confirmLabel: "Entfernen", danger: true })) remove.mutate(c.id);
                      }}
                    >
                      <Trash2 />
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="text-[12px] text-ink-3">
              {d.recomputeRequestedAt
                ? "Neuberechnung der Fristen offener Tickets ist vorgemerkt (läuft im Hintergrund innerhalb einer Minute)."
                : d.lastRecomputeAt
                  ? `Fristen zuletzt neu berechnet am ${formatDateTime(d.lastRecomputeAt)} (${d.lastRecomputeCount ?? 0} Ticket(s) geändert).`
                  : null}
            </p>
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <p className="font-semibold">Feiertage {year}</p>
              <div className="flex gap-0.5">
                <Button variant="ghost" size="icon-sm" onClick={() => setYear(year - 1)} aria-label="Vorheriges Jahr">
                  <ChevronLeft />
                </Button>
                <Button variant="ghost" size="icon-sm" onClick={() => setYear(year + 1)} aria-label="Nächstes Jahr">
                  <ChevronRight />
                </Button>
              </div>
            </div>
            {d.holidays.length ? (
              <ul className="divide-y divide-line rounded-md border border-line" aria-label={`Feiertage ${year}`}>
                {d.holidays.map((h) => (
                  <li key={h.date} className="flex items-center gap-2 px-3 py-1.5">
                    <span className="tnum w-28 shrink-0 text-ink-2">{dayLabel(h.date)}</span>
                    <span className="min-w-0 flex-1 truncate">{h.name}</span>
                    <span className={cn("shrink-0 text-[12px]", h.source === "custom" ? "text-accent" : "text-ink-3")}>{SOURCE_LABEL[h.source]}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="rounded-md border border-dashed border-line px-3 py-6 text-center text-ink-2">Keine Feiertage – die SLA-Uhr läuft an allen Arbeitstagen.</p>
            )}
          </div>
        </div>
      )}
    </Panel>
  );
}
