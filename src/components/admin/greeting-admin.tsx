"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/input";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import { apiFetch } from "@/lib/client/api";
import { showError, useCan } from "@/lib/client/queries";
import { SALUTATION_LABEL } from "@/lib/greeting";
import type { SalutationSuggestion } from "@/modules/organizations/greeting-learning";
import { Panel } from "./shared";

/** Ansprechpartner ohne Anrede, für die frühere Antworten Frau/Herr nahelegen – prüfen und übernehmen. */
function SalutationSuggestions() {
  const qc = useQueryClient();
  const [load, setLoad] = React.useState(false);
  const list = useQuery({
    queryKey: ["salutation-suggestions"],
    queryFn: () => apiFetch<{ suggestions: SalutationSuggestion[]; checked: number }>("/api/v1/admin/salutation-suggestions"),
    enabled: load,
  });
  const [excluded, setExcluded] = React.useState<Set<string>>(new Set());
  const apply = useMutation({
    mutationFn: (items: { contactId: string; salutation: "MR" | "MS" }[]) => apiFetch<{ updated: number; skipped: number }>("/api/v1/admin/salutation-suggestions", { method: "POST", body: { items } }),
    onSuccess: (r) => {
      toast.success(`Anrede bei ${r.updated} Ansprechpartner${r.updated === 1 ? "" : "n"} übernommen`);
      setExcluded(new Set());
      void qc.invalidateQueries({ queryKey: ["salutation-suggestions"] });
      void qc.invalidateQueries({ queryKey: ["ticket-mail"] });
      void qc.invalidateQueries({ queryKey: ["organization"] });
    },
    onError: showError,
  });
  if (!load)
    return (
      <div className="border-t border-line px-4 py-3">
        <p className="mb-2 text-[12px] text-ink-2">Ansprechpartner ohne Anrede: Der ServiceDesk liest, wie die Mitarbeiter sie bisher angesprochen haben („Guten Tag Frau Albrecht“), und schlägt Frau/Herr vor.</p>
        <Button size="sm" onClick={() => setLoad(true)}>
          Vorschläge aus früheren Antworten
        </Button>
      </div>
    );
  const items = list.data?.suggestions ?? [];
  const chosen = items.filter((s) => !excluded.has(s.contactId));
  return (
    <div className="border-t border-line px-4 py-3" data-testid="salutation-suggestions">
      <ErrorNote error={list.error} />
      {!list.data ? (
        <Skeleton className="h-20" />
      ) : items.length === 0 ? (
        <p className="text-[12px] text-ink-2">Keine Vorschläge – {list.data.checked} Ansprechpartner ohne Anrede mit früheren Antworten geprüft.</p>
      ) : (
        <>
          <p className="mb-2 text-[12px] text-ink-2">
            {items.length} Vorschläge ({list.data.checked} Ansprechpartner ohne Anrede geprüft). Abgewählte bleiben ohne Anrede.
          </p>
          <div className="scroll-thin max-h-80 overflow-auto rounded-md border border-line">
            <table className="w-full border-collapse text-left text-[13px]">
              <thead>
                <tr className="border-b border-line text-[12px] text-ink-3">
                  <th className="w-8 py-1.5 pl-3" />
                  <th className="py-1.5 font-medium">Ansprechpartner</th>
                  <th className="py-1.5 font-medium">Kunde</th>
                  <th className="py-1.5 font-medium">Anrede</th>
                  <th className="py-1.5 pr-3 font-medium">Bisher</th>
                </tr>
              </thead>
              <tbody>
                {items.map((s) => (
                  <tr key={s.contactId} className="border-b border-line last:border-0">
                    <td className="py-1.5 pl-3">
                      <Checkbox
                        aria-label={`Anrede für ${s.name} übernehmen`}
                        checked={!excluded.has(s.contactId)}
                        onChange={(e) =>
                          setExcluded((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.delete(s.contactId);
                            else next.add(s.contactId);
                            return next;
                          })
                        }
                      />
                    </td>
                    <td className="py-1.5">
                      {s.name}
                      {s.email ? <span className="block text-[11px] text-ink-3">{s.email}</span> : null}
                    </td>
                    <td className="py-1.5">{s.organization.name}</td>
                    <td className="py-1.5">{SALUTATION_LABEL[s.salutation]}</td>
                    <td className="py-1.5 pr-3 text-ink-2">
                      {s.example ? `„${s.example.replace(/,$/, "")}“` : "–"} <span className="text-ink-3">({s.basedOn}×)</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Button className="mt-2" variant="primary" size="sm" disabled={chosen.length === 0 || apply.isPending} onClick={() => apply.mutate(chosen.map((s) => ({ contactId: s.contactId, salutation: s.salutation })))}>
            {apply.isPending ? "Wird übernommen …" : `Anrede bei ${chosen.length} übernehmen`}
          </Button>
        </>
      )}
    </div>
  );
}

/** Verwaltung → E-Mail → „Anrede in Antworten“ (src/lib/greeting.ts). */
export function ReplyGreetingPanel() {
  const qc = useQueryClient();
  const canWriteCustomers = useCan("customer.write");
  const setting = useQuery({ queryKey: ["reply-greeting"], queryFn: () => apiFetch<{ enabled: boolean }>("/api/v1/admin/reply-greeting") });
  const update = useMutation({
    mutationFn: (enabled: boolean) => apiFetch<{ enabled: boolean }>("/api/v1/admin/reply-greeting", { method: "PUT", body: { enabled } }),
    onSuccess: (data) => {
      qc.setQueryData(["reply-greeting"], data);
      // Antwortfenster offener Tickets lesen die Einstellung mit den Angaben zum E-Mail-Versand.
      void qc.invalidateQueries({ queryKey: ["ticket-mail"] });
      toast.success(data.enabled ? "Antworten beginnen mit der Anrede" : "Antworten beginnen leer");
    },
    onError: showError,
  });
  return (
    <Panel title="Anrede in Antworten" description="Das Antwortfenster beginnt mit der Anrede an den ersten Empfänger – in seiner Sprache.">
      <div className="space-y-2 px-4 py-3.5">
        <ErrorNote error={setting.error} />
        {!setting.data ? (
          <Skeleton className="h-6 w-64" />
        ) : (
          <label className="flex items-center gap-2">
            <Checkbox checked={setting.data.enabled} disabled={update.isPending} onChange={(e) => update.mutate(e.target.checked)} /> Antworten mit der Anrede vorbelegen
          </label>
        )}
        <ul className="list-disc space-y-0.5 pl-5 text-[12px] text-ink-2">
          <li>Mit Anrede beim Ansprechpartner (Frau/Herr): „Guten Tag Frau Albrecht,“ bzw. „Hello Ms Albright,“.</li>
          <li>Ohne Anrede, mit Vor- und Nachnamen: „Guten Tag Anna Albrecht,“. Sonst oder bei unbekannten Empfängern: „Guten Tag,“.</li>
          <li>Wurde der Ansprechpartner früher anders angesprochen (z. B. „Hallo Anna,“), beginnt die Antwort so – gelernt aus den Antworten der Mitarbeiter.</li>
          <li>Die Anrede kommt aus Lexware Office (Herr/Frau) oder wird beim Ansprechpartner gepflegt. Nur die Anrede gilt als leere Antwort; KI-Entwürfe übernehmen sie.</li>
        </ul>
      </div>
      {canWriteCustomers ? <SalutationSuggestions /> : null}
    </Panel>
  );
}
