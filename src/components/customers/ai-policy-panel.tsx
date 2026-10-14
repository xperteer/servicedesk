"use client";

import { ShieldCheck, ShieldOff } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { useSetAiPolicy } from "@/lib/client/ai";
import { showError, type OrganizationDto } from "@/lib/client/queries";
import { formatDateTime } from "@/lib/format";

/**
 * Kundenseite → „KI-Verarbeitung“: ob Inhalte dieses Kunden an KI-Anbieter übermittelt werden dürfen (Datenschutz).
 * Ändern dürfen nur Administratoren; jede Änderung steht im Audit-Log.
 */
export function AiPolicyPanel({ organization }: { organization: OrganizationDto }) {
  const confirm = useConfirm();
  const update = useSetAiPolicy(organization.id);
  const allowed = organization.aiProcessing === "ALLOWED";
  const toggle = async () => {
    const ok = await confirm(
      allowed
        ? {
            title: "KI-Verarbeitung für diesen Kunden ausschalten?",
            description: "Danach gehen keine Inhalte dieses Kunden mehr an KI-Anbieter: keine Ticket-Analysen, keine Wissensentwürfe, keine Einträge im KI-Suchindex (vorhandene werden sofort entfernt). Seine Tickets bleiben über die Volltextsuche auffindbar.",
            confirmLabel: "KI-Verarbeitung ausschalten",
            danger: true,
          }
        : {
            title: "KI-Verarbeitung für diesen Kunden erlauben?",
            description: "Ticketinhalte dieses Kunden dürfen dann an die eingestellten KI-Anbieter übermittelt werden (Analyse, Suchindex). Bitte vorher klären, ob der Kunde zugestimmt hat bzw. der Vertrag es erlaubt.",
            confirmLabel: "KI-Verarbeitung erlauben",
          },
    );
    if (ok) update.mutate({ aiProcessing: allowed ? "DISABLED" : "ALLOWED" }, { onSuccess: () => toast.success(allowed ? "KI-Verarbeitung ausgeschaltet" : "KI-Verarbeitung erlaubt"), onError: showError });
  };
  return (
    <div className="space-y-2 px-4 py-3" data-testid="ai-policy">
      <p className="flex items-center gap-2">
        {allowed ? <ShieldCheck className="size-4 text-ok" aria-hidden /> : <ShieldOff className="size-4 text-danger" aria-hidden />}
        <span className="font-medium">{allowed ? "Erlaubt" : "Ausgeschaltet"}</span>
      </p>
      <p className="text-[12px] text-ink-3">
        {allowed
          ? "Inhalte dieses Kunden dürfen an die eingestellten KI-Anbieter gehen (ohne interne Notizen und Anhänge)."
          : "Keine Inhalte dieses Kunden gehen an KI-Anbieter – weder für Analysen noch für den Suchindex."}
        {organization.aiProcessingChangedAt ? ` Geändert am ${formatDateTime(organization.aiProcessingChangedAt)}.` : ""}
      </p>
      {organization.canManageAi ? (
        <Button size="sm" variant={allowed ? "danger" : "secondary"} disabled={update.isPending} onClick={toggle}>
          {allowed ? "KI-Verarbeitung ausschalten" : "KI-Verarbeitung erlauben"}
        </Button>
      ) : null}
    </div>
  );
}
