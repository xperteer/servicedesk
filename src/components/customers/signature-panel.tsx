"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Eraser, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { apiFetch } from "@/lib/client/api";
import { showError, type OrganizationDto } from "@/lib/client/queries";
import { formatDateTime } from "@/lib/format";

type LearnResult = { marker: string | null; anchor: string | null };

/**
 * Signatur eines Kunden: Die KI lernt aus den letzten Kundennachrichten die Zeile, mit der die Signatur beginnt.
 * Danach klappt der Ticketverlauf sie zuverlässig ein. Ohne Muster greift die eingebaute Erkennung.
 */
export function SignaturePanel({ organization, canWrite }: { organization: OrganizationDto; canWrite: boolean }) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const base = `/api/v1/organizations/${organization.id}/signature`;
  const marker = organization.signatureMarker ?? null;
  const anchor = organization.signatureAnchor ?? null;

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["organization", organization.id] });
    void qc.invalidateQueries({ queryKey: ["ticket"] });
  };
  const learn = useMutation({
    mutationFn: () => apiFetch<LearnResult>(base, { method: "POST" }),
    onSuccess: (result) => {
      refresh();
      if (result.marker) toast.success(`Signatur erkannt ab „${result.marker}“.`);
      else if (result.anchor) toast.success(`Signatur erkannt an der Firmen-Zeile „${result.anchor}“.`);
      else toast.error("Keine verlässliche Signatur-Zeile gefunden. Es bleibt bei der eingebauten Erkennung.");
    },
    onError: showError,
  });
  const clear = useMutation({
    mutationFn: () => apiFetch<{ ok: true }>(base, { method: "DELETE" }),
    onSuccess: () => {
      refresh();
      toast.success("Signatur-Muster entfernt.");
    },
    onError: showError,
  });

  return (
    <div className="space-y-2.5 px-4 py-3">
      <p className="text-[13px]">
        {marker || anchor ? (
          <>
            {marker ? (
              <>
                Signatur beginnt mit <span className="font-medium">„{marker}“</span>
              </>
            ) : (
              <>
                Signatur endet bei der Firmen-Zeile <span className="font-medium">„{anchor}“</span>
              </>
            )}
            {organization.signatureMarkerAt ? <span className="text-ink-3"> · gelernt am {formatDateTime(organization.signatureMarkerAt)}</span> : null}
          </>
        ) : (
          <span className="text-ink-3">Kein Muster gelernt. Die Signatur wird mit der eingebauten Erkennung eingeklappt.</span>
        )}
      </p>
      {canWrite ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" disabled={learn.isPending} onClick={() => learn.mutate()}>
            <Sparkles className="size-3.5" /> {marker || anchor ? "Neu lernen" : "Signatur lernen"}
          </Button>
          {marker || anchor ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={clear.isPending}
              onClick={async () => {
                if (await confirm({ title: "Signatur-Muster entfernen?", description: "Danach greift wieder nur die eingebaute Erkennung.", confirmLabel: "Entfernen" })) clear.mutate();
              }}
            >
              <Eraser className="size-3.5" /> Muster entfernen
            </Button>
          ) : null}
        </div>
      ) : null}
      <p className="text-[12px] text-ink-3">
        Die KI analysiert dafür die letzten Kundennachrichten. Das geht nur, wenn die KI-Verarbeitung für diesen Kunden erlaubt ist.
      </p>
    </div>
  );
}
