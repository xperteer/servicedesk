"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Checkbox, Field, Input } from "@/components/ui/input";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/overlays";
import { apiFetch } from "@/lib/client/api";
import { invalidateForwardTargets, useAdminForwardTargets, type ForwardTargetDto, type ForwardTargetPatch } from "@/lib/client/mail";
import { showError } from "@/lib/client/queries";
import { cn } from "@/lib/utils";
import { bodyRow, headRow, Panel, th } from "./shared";

/** Verwaltung → E-Mail → „Weiterleitungsziele“: gespeicherte Empfänger für Weiterleitungen an Dritte. */

function TargetForm({ target, nextSortOrder, onClose }: { target?: ForwardTargetDto; nextSortOrder: number; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = React.useState(target?.name ?? "");
  const [address, setAddress] = React.useState(target?.address ?? "");
  const [description, setDescription] = React.useState(target?.description ?? "");
  const [isActive, setIsActive] = React.useState(target?.isActive ?? true);
  const save = useMutation({
    mutationFn: () => {
      const body: ForwardTargetPatch = { name: name.trim(), address: address.trim(), description: description.trim() || null, isActive, ...(target ? {} : { sortOrder: nextSortOrder }) };
      return target ? apiFetch(`/api/v1/admin/forward-targets/${target.id}`, { method: "PATCH", body }) : apiFetch("/api/v1/admin/forward-targets", { method: "POST", body });
    },
    onSuccess: () => {
      invalidateForwardTargets(qc);
      toast.success(target ? "Weiterleitungsziel gespeichert" : "Weiterleitungsziel angelegt");
      onClose();
    },
  });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
      className="space-y-3"
    >
      <Field label="Name" hint="So erscheint das Ziel im Weiterleitungs-Editor und im Verlauf, z. B. „SAP Support“.">
        <Input value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} autoFocus />
      </Field>
      <Field label="E-Mail-Adresse">
        <Input type="email" value={address} onChange={(e) => setAddress(e.target.value)} required maxLength={254} placeholder="support@hersteller.example" />
      </Field>
      <Field label="Beschreibung (optional)" hint="Hinweis für die Kollegen, z. B. wofür dieses Ziel gedacht ist.">
        <Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={300} />
      </Field>
      <label className="flex items-center gap-2">
        <Checkbox checked={isActive} onChange={(e) => setIsActive(e.target.checked)} /> Aktiv (beim Weiterleiten auswählbar)
      </label>
      <ErrorNote error={save.error} />
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Abbrechen
        </Button>
        <Button type="submit" variant="primary" disabled={save.isPending || name.trim().length < 2 || !address.trim()}>
          {target ? "Ziel speichern" : "Ziel anlegen"}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function ForwardTargetsPanel() {
  const qc = useQueryClient();
  const targets = useAdminForwardTargets();
  const confirm = useConfirm();
  const [dialog, setDialog] = React.useState<{ open: boolean; target?: ForwardTargetDto }>({ open: false });
  const close = () => setDialog((d) => ({ ...d, open: false }));
  const items = targets.data ?? [];
  const mutation = <T,>(fn: (input: T) => Promise<unknown>, message?: string) => ({
    mutationFn: fn,
    onSuccess: () => {
      invalidateForwardTargets(qc);
      if (message) toast.success(message);
    },
    onError: (error: Error) => {
      showError(error);
      invalidateForwardTargets(qc);
    },
  });
  const setActive = useMutation(mutation(({ id, isActive }: { id: string; isActive: boolean }) => apiFetch(`/api/v1/admin/forward-targets/${id}`, { method: "PATCH", body: { isActive } })));
  const remove = useMutation(mutation((id: string) => apiFetch(`/api/v1/admin/forward-targets/${id}`, { method: "DELETE" }), "Weiterleitungsziel gelöscht"));
  const busy = setActive.isPending || remove.isPending;
  const nextSortOrder = Math.min(10_000, Math.max(0, ...items.map((t) => t.sortOrder)) + 10);

  return (
    <Panel
      title="Weiterleitungsziele"
      description="Gespeicherte Empfänger für „Weiterleiten“ im Ticket – etwa der Support eines Herstellers. Weiterleitungen gehen nur an Dritte, nie an den Kunden des Tickets."
      action={
        <Button variant="primary" size="sm" onClick={() => setDialog({ open: true })}>
          <Plus /> Ziel anlegen
        </Button>
      }
    >
      <ErrorNote error={targets.error} className="m-3" />
      {targets.isLoading ? <Skeleton className="m-4 h-16" /> : null}
      {targets.isSuccess && items.length === 0 ? (
        <p className="px-4 py-6 text-center text-ink-2">Noch keine Weiterleitungsziele. Legen Sie Empfänger an, an die Tickets häufig weitergeleitet werden – zum Beispiel „SAP Support“.</p>
      ) : null}
      {items.length > 0 ? (
        <table className="w-full min-w-[640px] border-collapse text-left">
          <thead>
            <tr className={headRow}>
              <th className={cn(th, "w-48 pl-4")}>Name</th>
              <th className={cn(th, "w-64")}>E-Mail-Adresse</th>
              <th className={th}>Beschreibung</th>
              <th className={cn(th, "w-40")}>Status</th>
              <th className="w-20" />
            </tr>
          </thead>
          <tbody>
            {items.map((t) => (
              <tr key={t.id} className={cn(bodyRow, !t.isActive && "text-ink-3")}>
                <td className="max-w-48 truncate pr-3 pl-4 font-medium" title={t.name}>
                  {t.name}
                </td>
                <td className="max-w-64 truncate pr-3" title={t.address}>
                  {t.address}
                </td>
                <td className="max-w-0 truncate pr-3 text-[12px] text-ink-2">{t.description ?? "–"}</td>
                <td>
                  <span className="flex items-center gap-1.5">
                    {t.isActive ? "Aktiv" : "Inaktiv"}
                    <Button variant="ghost" size="sm" disabled={busy} onClick={() => setActive.mutate({ id: t.id, isActive: !t.isActive })} aria-label={`${t.name} ${t.isActive ? "deaktivieren" : "aktivieren"}`}>
                      {t.isActive ? "Deaktivieren" : "Aktivieren"}
                    </Button>
                  </span>
                </td>
                <td className="pr-2 text-right">
                  <span className="flex justify-end gap-0.5">
                    <Button variant="ghost" size="icon-sm" onClick={() => setDialog({ open: true, target: t })} aria-label={`${t.name} bearbeiten`}>
                      <Pencil />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      disabled={busy}
                      onClick={async () => {
                        if (await confirm({ title: `Weiterleitungsziel „${t.name}“ löschen?`, description: "Bereits gesendete Weiterleitungen bleiben unverändert; Antworten dieser Adresse werden weiterhin zugeordnet.", confirmLabel: "Ziel löschen", danger: true })) remove.mutate(t.id);
                      }}
                      aria-label={`${t.name} löschen`}
                    >
                      <Trash2 />
                    </Button>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <Dialog open={dialog.open} onOpenChange={(o) => !o && close()}>
        <DialogContent title={dialog.target ? "Weiterleitungsziel bearbeiten" : "Weiterleitungsziel anlegen"}>
          <TargetForm target={dialog.target} nextSortOrder={nextSortOrder} onClose={close} />
        </DialogContent>
      </Dialog>
    </Panel>
  );
}
