"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ImageUp, RefreshCw, Trash2 } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { OrgLogo } from "@/components/common/org-logo";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Spinner } from "@/components/ui/misc";
import { apiFetch } from "@/lib/client/api";
import { showError, type OrganizationDto } from "@/lib/client/queries";
import { formatBytes, formatDateTime } from "@/lib/format";

type LogoDto = OrganizationDto["logo"];
type SearchResult = { found: boolean; reason: string | null; logo: LogoDto };

/** Zulässige Dateien für „Logo hochladen“ – geprüft wird serverseitig am Inhalt, hier nur die Vorauswahl im Dateidialog. */
const ACCEPT = "image/png,image/jpeg,image/gif,image/webp,image/x-icon,image/vnd.microsoft.icon,.ico";
const MAX_BYTES = 256 * 1024;

/**
 * Logo eines Kunden auf der Kundenseite: Vorschau, Herkunft, Stand der automatischen Suche und – mit dem Recht,
 * Kunden zu bearbeiten – „Logo neu suchen“, „Logo hochladen“ und „Logo entfernen“.
 */
export function LogoPanel({ organization, canWrite }: { organization: OrganizationDto; canWrite: boolean }) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const fileInput = React.useRef<HTMLInputElement>(null);
  const logo = organization.logo;
  const base = `/api/v1/organizations/${organization.id}/logo`;

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["organization", organization.id] });
    void qc.invalidateQueries({ queryKey: ["organizations"] });
    void qc.invalidateQueries({ queryKey: ["tickets"] });
    void qc.invalidateQueries({ queryKey: ["ticket"] });
  };
  const search = useMutation({
    mutationFn: () => apiFetch<SearchResult>(`${base}/search`, { method: "POST" }),
    onSuccess: (result) => {
      refresh();
      if (result.found) toast.success(`Logo von ${result.logo.domain ?? "der Website"} übernommen.`);
      else toast.error(`Kein Logo gefunden: ${result.reason ?? "unbekannter Grund"}`);
    },
    onError: showError,
  });
  const upload = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.set("file", file);
      return apiFetch<LogoDto>(base, { method: "POST", body: form });
    },
    onSuccess: () => {
      refresh();
      toast.success("Logo hochgeladen.");
    },
    onError: showError,
  });
  const remove = useMutation({
    mutationFn: () => apiFetch<LogoDto>(base, { method: "DELETE" }),
    onSuccess: () => {
      refresh();
      toast.success("Logo entfernt. Es wird nicht mehr automatisch gesucht.");
    },
    onError: showError,
  });
  const busy = search.isPending || upload.isPending || remove.isPending;

  const onFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > MAX_BYTES) {
      toast.error("Das Logo darf höchstens 256 KB groß sein.");
      return;
    }
    upload.mutate(file);
  };

  let status: string;
  if (logo.url && logo.source === "UPLOADED") status = `Hochgeladen${logo.updatedAt ? ` am ${formatDateTime(logo.updatedAt)}` : ""}.`;
  else if (logo.url) status = `Gefunden auf ${logo.domain ?? "der Website des Kunden"}${logo.updatedAt ? ` am ${formatDateTime(logo.updatedAt)}` : ""}.`;
  else if (!logo.autoFetch) status = "Entfernt – es wird nicht automatisch gesucht.";
  else if (!logo.searchEnabled) status = "Kein Logo. Die Suche im Internet ist ausgeschaltet.";
  else if (logo.searchDomains.length === 0) status = "Kein Logo. Für die Suche fehlt eine Kunden-Domain (Freemail-Domains zählen nicht).";
  else if (logo.pending) status = "Kein Logo. Die Suche ist angefordert und folgt in wenigen Minuten.";
  else if (logo.error) status = `Kein Logo gefunden${logo.checkedAt ? ` (${formatDateTime(logo.checkedAt)})` : ""}: ${logo.error}`;
  else status = "Kein Logo. Die Suche folgt automatisch.";

  return (
    <div className="space-y-3 px-4 py-3" aria-live="polite">
      <div className="flex items-center gap-3">
        <OrgLogo name={organization.name} logoUrl={logo.url} size={56} />
        <div className="min-w-0 text-[12px] text-ink-2">
          <p>{status}</p>
          {logo.url && logo.format ? (
            <p className="text-ink-3">
              {logo.format}
              {logo.sizeBytes != null ? `, ${formatBytes(logo.sizeBytes)}` : ""}
            </p>
          ) : null}
        </div>
      </div>
      {canWrite ? (
        <div className="flex flex-wrap gap-1.5">
          {logo.searchEnabled ? (
            <Button size="sm" onClick={() => search.mutate()} disabled={busy || logo.searchDomains.length === 0} title={logo.searchDomains.length ? `Sucht auf ${logo.searchDomains.join(", ")}` : "Keine Kunden-Domain hinterlegt"}>
              {search.isPending ? <Spinner className="size-3.5" /> : <RefreshCw />} Logo neu suchen
            </Button>
          ) : null}
          <Button size="sm" onClick={() => fileInput.current?.click()} disabled={busy}>
            {upload.isPending ? <Spinner className="size-3.5" /> : <ImageUp />} Logo hochladen
          </Button>
          {logo.url ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={async () => {
                const ok = await confirm({ title: "Logo entfernen?", description: "Das Logo wird gelöscht und danach nicht mehr automatisch gesucht. „Logo neu suchen“ schaltet die Suche wieder ein.", confirmLabel: "Logo entfernen", danger: true });
                if (ok) remove.mutate();
              }}
            >
              <Trash2 /> Logo entfernen
            </Button>
          ) : null}
          <input ref={fileInput} type="file" accept={ACCEPT} className="hidden" onChange={onFile} aria-label="Logodatei auswählen" data-testid="logo-file" />
        </div>
      ) : null}
      {canWrite ? <p className="text-[11px] text-ink-3">PNG, JPEG, GIF, WebP oder ICO, höchstens 256 KB. Gesucht wird nur auf der Website der Kunden-Domain.</p> : null}
    </div>
  );
}
