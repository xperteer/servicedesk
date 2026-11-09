"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Checkbox } from "@/components/ui/input";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import { apiFetch } from "@/lib/client/api";
import { showError } from "@/lib/client/queries";
import { Panel } from "./shared";

/** Verwaltung → E-Mail → „Anrede in Antworten“ (src/lib/greeting.ts). */
export function ReplyGreetingPanel() {
  const qc = useQueryClient();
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
          <li>Die Anrede kommt aus Lexware Office (Herr/Frau) oder wird beim Ansprechpartner gepflegt. Nur die Anrede gilt als leere Antwort; KI-Entwürfe übernehmen sie.</li>
        </ul>
      </div>
    </Panel>
  );
}
