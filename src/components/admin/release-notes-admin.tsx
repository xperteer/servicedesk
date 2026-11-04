"use client";

import { Plus, Trash2, X } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Checkbox, Field, Input, NativeSelect, Textarea } from "@/components/ui/input";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/overlays";
import { showError, useMeta } from "@/lib/client/queries";
import { useDeleteReleaseNote, useReleaseNotes, useSaveReleaseNote, type ReleaseNoteDto } from "@/lib/client/release-notes";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { SECTION_KINDS, SECTION_LABEL, MAX_SECTIONS, type SectionKind } from "@/modules/releasenotes/model";
import { bodyRow, headRow, Panel, th } from "./shared";

type Draft = {
  id: string | null;
  product: string;
  version: string;
  title: string;
  summary: string;
  sections: { kind: SectionKind; text: string }[];
  audience: "ALL" | "SELECTED";
  organizationIds: string[];
};

const emptyDraft = (): Draft => ({ id: null, product: "", version: "", title: "", summary: "", sections: [{ kind: "NEW", text: "" }], audience: "ALL", organizationIds: [] });

function toDraft(n: ReleaseNoteDto): Draft {
  return {
    id: n.id,
    product: n.product,
    version: n.version,
    title: n.title,
    summary: n.summary ?? "",
    sections: n.sections.length ? n.sections.map((s) => ({ kind: s.kind, text: s.items.join("\n") })) : [{ kind: "NEW", text: "" }],
    audience: n.audience,
    organizationIds: n.organizationIds,
  };
}

/** Eingabe der Maske in die Form, die die Schnittstelle erwartet (ein Punkt je Zeile). */
function toInput(d: Draft, status: "DRAFT" | "PUBLISHED") {
  return {
    product: d.product.trim(),
    version: d.version.trim(),
    title: d.title.trim(),
    summary: d.summary.trim() || null,
    sections: d.sections
      .map((s) => ({ kind: s.kind, items: s.text.split("\n").map((l) => l.trim()).filter(Boolean) }))
      .filter((s) => s.items.length > 0),
    audience: d.audience,
    organizationIds: d.audience === "SELECTED" ? d.organizationIds : [],
    status,
  };
}

const STATUS_LABEL = { DRAFT: "Entwurf", PUBLISHED: "Veröffentlicht" } as const;

export function ReleaseNotesTab() {
  const notes = useReleaseNotes();
  const [editing, setEditing] = React.useState<Draft | null>(null);
  return (
    <Panel
      title="Versionshinweise"
      description="Änderungen je Add-on-Lösung. Kunden sehen im Kundenportal nur veröffentlichte Hinweise – für alle oder nur für die ausgewählten Kunden."
      action={
        <Button size="sm" variant="primary" onClick={() => setEditing(emptyDraft())}>
          <Plus /> Neuer Hinweis
        </Button>
      }
    >
      {notes.isLoading ? (
        <div className="p-4">
          <Skeleton className="h-24" />
        </div>
      ) : notes.error ? (
        <div className="p-4">
          <ErrorNote error={notes.error} />
        </div>
      ) : notes.data && notes.data.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-[13px]">
            <thead>
              <tr className={headRow}>
                <th className={cn(th, "px-3")}>Produkt</th>
                <th className={cn(th, "px-3")}>Version</th>
                <th className={cn(th, "px-3")}>Titel</th>
                <th className={cn(th, "px-3")}>Sichtbar für</th>
                <th className={cn(th, "px-3")}>Status</th>
                <th className={cn(th, "px-3")}>Veröffentlicht</th>
              </tr>
            </thead>
            <tbody>
              {notes.data.map((n) => (
                <tr key={n.id} className={cn(bodyRow, "cursor-pointer hover:bg-surface-2")} onClick={() => setEditing(toDraft(n))} data-testid="release-note-row">
                  <td className="px-3 py-2 font-medium">{n.product}</td>
                  <td className="tnum px-3 py-2">{n.version}</td>
                  <td className="px-3 py-2">{n.title}</td>
                  <td className="px-3 py-2 text-ink-2">{n.audience === "ALL" ? "Alle Kunden" : `${n.organizationIds.length} ausgewählte`}</td>
                  <td className="px-3 py-2">{STATUS_LABEL[n.status]}</td>
                  <td className="px-3 py-2 text-ink-2">{n.publishedAt ? formatDate(n.publishedAt) : "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="px-4 py-6 text-ink-2">Noch keine Versionshinweise. Mit „Neuer Hinweis“ den ersten anlegen.</p>
      )}
      {editing ? <Editor key={editing.id ?? "new"} initial={editing} onClose={() => setEditing(null)} /> : null}
    </Panel>
  );
}

function Editor({ initial, onClose }: { initial: Draft; onClose: () => void }) {
  const [d, setD] = React.useState<Draft>(initial);
  const [orgFilter, setOrgFilter] = React.useState("");
  const meta = useMeta();
  const save = useSaveReleaseNote();
  const remove = useDeleteReleaseNote();
  const confirm = useConfirm();
  const notes = useReleaseNotes();
  const products = Array.from(new Set((notes.data ?? []).map((n) => n.product))).sort();
  const organizations = (meta.data?.organizations ?? []).filter((o) => o.name.toLowerCase().includes(orgFilter.trim().toLowerCase()));
  const published = notes.data?.find((n) => n.id === d.id)?.status === "PUBLISHED";

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setD((prev) => ({ ...prev, [key]: value }));
  const setSection = (i: number, patch: Partial<Draft["sections"][number]>) => setD((prev) => ({ ...prev, sections: prev.sections.map((s, j) => (j === i ? { ...s, ...patch } : s)) }));

  const submit = async (status: "DRAFT" | "PUBLISHED") => {
    if (status === "PUBLISHED") {
      const ok = await confirm({
        title: published ? "Änderungen veröffentlichen?" : "Versionshinweis veröffentlichen?",
        description: published ? "Die gewählten Kunden sehen die geänderte Fassung sofort im Kundenportal." : "Die gewählten Kunden sehen den Hinweis sofort im Kundenportal.",
        confirmLabel: "Veröffentlichen",
      });
      if (!ok) return;
    }
    save.mutate(
      { id: d.id, input: toInput(d, status) },
      {
        onSuccess: () => {
          toast.success(status === "PUBLISHED" ? "Veröffentlicht" : "Entwurf gespeichert");
          onClose();
        },
        onError: showError,
      },
    );
  };

  const removeDraft = async () => {
    const ok = await confirm({ title: "Entwurf löschen?", description: "Der Entwurf wird endgültig entfernt.", confirmLabel: "Löschen", danger: true });
    if (ok && d.id) remove.mutate(d.id, { onSuccess: () => { toast.success("Entwurf gelöscht"); onClose(); }, onError: showError });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent title={d.id ? "Versionshinweis bearbeiten" : "Neuer Versionshinweis"} description="Klartext je Punkt. Die Vorschau zeigt, wie Kunden den Hinweis im Portal sehen." wide>
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Produkt" hint="Zum Beispiel „Lexware-Anbindung“ oder „Monitoring“">
            <Input value={d.product} onChange={(e) => set("product", e.target.value)} list="release-products" maxLength={80} />
            <datalist id="release-products">{products.map((p) => <option key={p} value={p} />)}</datalist>
          </Field>
          <Field label="Version" hint="Zum Beispiel 2.4.0">
            <Input value={d.version} onChange={(e) => set("version", e.target.value)} maxLength={40} />
          </Field>
          <Field label="Titel" className="md:col-span-2">
            <Input value={d.title} onChange={(e) => set("title", e.target.value)} maxLength={160} placeholder="Was ändert sich für den Kunden?" />
          </Field>
          <Field label="Zusammenfassung" hint="Ein bis zwei Sätze, bis 500 Zeichen" className="md:col-span-2">
            <Textarea rows={2} value={d.summary} onChange={(e) => set("summary", e.target.value)} maxLength={500} />
          </Field>
        </div>

        <div className="mt-5 space-y-3">
          <p className="text-[13px] font-medium">Inhalt</p>
          {d.sections.map((s, i) => (
            <div key={i} className="rounded-lg border border-line p-3">
              <div className="flex items-center gap-2">
                <NativeSelect aria-label="Abschnitt" value={s.kind} onChange={(e) => setSection(i, { kind: e.target.value as SectionKind })} className="w-44">
                  {SECTION_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {SECTION_LABEL[k]}
                    </option>
                  ))}
                </NativeSelect>
                <span className="flex-1" />
                <Button size="icon-sm" variant="ghost" aria-label="Abschnitt entfernen" onClick={() => set("sections", d.sections.filter((_, j) => j !== i))}>
                  <Trash2 />
                </Button>
              </div>
              <Textarea className="mt-2" rows={3} aria-label={`Punkte für ${SECTION_LABEL[s.kind]}`} placeholder={"Ein Punkt je Zeile"} value={s.text} onChange={(e) => setSection(i, { text: e.target.value })} />
            </div>
          ))}
          {d.sections.length < MAX_SECTIONS ? (
            <Button size="sm" onClick={() => set("sections", [...d.sections, { kind: "IMPROVED", text: "" }])}>
              <Plus /> Abschnitt hinzufügen
            </Button>
          ) : null}
        </div>

        <fieldset className="mt-5 space-y-3">
          <legend className="text-[13px] font-medium">Sichtbar für</legend>
          <div className="flex flex-wrap gap-4 text-[13px]">
            <label className="flex items-center gap-2">
              <input type="radio" name="audience" checked={d.audience === "ALL"} onChange={() => set("audience", "ALL")} /> Alle Kunden
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" name="audience" checked={d.audience === "SELECTED"} onChange={() => set("audience", "SELECTED")} /> Ausgewählte Kunden
            </label>
          </div>
          {d.audience === "SELECTED" ? (
            <div className="rounded-lg border border-line">
              <div className="flex items-center gap-2 border-b border-line p-2">
                <Input value={orgFilter} onChange={(e) => setOrgFilter(e.target.value)} placeholder="Kunde suchen" aria-label="Kunde suchen" className="h-8" />
                <span className="shrink-0 text-[12px] text-ink-2">{d.organizationIds.length} ausgewählt</span>
              </div>
              <ul className="scroll-thin max-h-56 overflow-y-auto p-1">
                {organizations.map((o) => (
                  <li key={o.id}>
                    <label className="flex items-center gap-2 rounded px-2 py-1.5 text-[13px] hover:bg-surface-2">
                      <Checkbox
                        checked={d.organizationIds.includes(o.id)}
                        onChange={(e) => set("organizationIds", e.target.checked ? [...d.organizationIds, o.id] : d.organizationIds.filter((x) => x !== o.id))}
                      />
                      {o.name}
                    </label>
                  </li>
                ))}
              </ul>
              {d.organizationIds.length > 0 ? (
                <div className="flex flex-wrap gap-1.5 border-t border-line p-2">
                  {(meta.data?.organizations ?? []).filter((o) => d.organizationIds.includes(o.id)).map((o) => (
                    <button key={o.id} type="button" onClick={() => set("organizationIds", d.organizationIds.filter((x) => x !== o.id))} className="inline-flex items-center gap-1 rounded bg-surface-2 px-2 py-0.5 text-[12px] hover:bg-line">
                      {o.name} <X className="size-3" aria-hidden />
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </fieldset>

        <DialogFooter>
          {d.id && !published ? (
            <Button variant="danger" onClick={removeDraft} disabled={remove.isPending} className="mr-auto">
              Entwurf löschen
            </Button>
          ) : null}
          <Button onClick={onClose}>Abbrechen</Button>
          <Button onClick={() => void submit("DRAFT")} disabled={save.isPending}>
            {published ? "Als Entwurf zurücksetzen" : "Als Entwurf speichern"}
          </Button>
          <Button variant="primary" onClick={() => void submit("PUBLISHED")} disabled={save.isPending}>
            {published ? "Änderungen veröffentlichen" : "Veröffentlichen"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
