"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import * as React from "react";
import { toast } from "sonner";
import { PriorityMark, TagChip } from "@/components/common/badges";
import { RichTextEditor, type RichTextEditorHandle } from "@/components/common/editor";
import { Picker } from "@/components/common/picker";
import { Button } from "@/components/ui/button";
import { Field, Input, Label } from "@/components/ui/input";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import type { TicketChannel, TicketPriority } from "@/generated/prisma/enums";
import { apiFetch } from "@/lib/client/api";
import { invalidateTicket, useMeta, useOrganizationOptions, type TicketDto } from "@/lib/client/queries";
import { fromLocalInputValue } from "@/lib/format";
import { CHANNEL_LABEL, PRIORITY_LABEL, PRIORITY_ORDER } from "@/lib/labels";
import type { CreateTicketInput } from "@/modules/tickets/schemas";
import { AttachButton, PendingFileChips, type PendingFile } from "./attachments";

const CHANNELS = ["MANUAL", "PHONE", "EMAIL"] as const satisfies readonly TicketChannel[];
type UserChannel = (typeof CHANNELS)[number];

/** Formular „Neues Ticket“. Optional als Folgeticket (`?followUpOf=<Nummer>`) oder für einen Kunden (`?organizationId=`). */
export function NewTicketForm() {
  const params = useSearchParams();
  const followUpOf = params.get("followUpOf");
  const origin = useQuery({ queryKey: ["ticket", followUpOf], queryFn: () => apiFetch<TicketDto>(`/api/v1/tickets/${followUpOf}`), enabled: Boolean(followUpOf) });
  if (followUpOf && origin.isLoading) {
    return (
      <div className="mx-auto max-w-5xl space-y-3 px-5 py-6">
        <Skeleton className="h-7 w-64" />
        <Skeleton className="h-72" />
      </div>
    );
  }
  // Das Formular startet mit den Werten des Ursprungstickets (Folgeticket) bzw. des gewählten Kunden.
  return <TicketForm key={origin.data?.id ?? "neu"} origin={origin.data} initialOrganizationId={params.get("organizationId")} />;
}

function TicketForm({ origin, initialOrganizationId }: { origin: TicketDto | undefined; initialOrganizationId: string | null }) {
  const router = useRouter();
  const qc = useQueryClient();
  const meta = useMeta();

  const [organizationId, setOrganizationIdState] = React.useState<string | null>(origin?.organization.id ?? initialOrganizationId);
  /** undefined = automatisch (Hauptansprechpartner des Kunden), null = ausdrücklich keiner */
  const [contactChoice, setContactChoice] = React.useState<string | null | undefined>(origin ? (origin.contact?.id ?? null) : undefined);
  /** undefined = Standardvertrag des Kunden, null = ausdrücklich kein Vertrag */
  const [contractId, setContractId] = React.useState<string | null | undefined>(undefined);
  const [subject, setSubject] = React.useState(origin ? `Folgeticket zu #${origin.number}: ${origin.subject}`.slice(0, 250) : "");
  const [descriptionHtml, setDescriptionHtml] = React.useState("");
  const [priority, setPriority] = React.useState<TicketPriority>("NORMAL");
  const [channel, setChannel] = React.useState<UserChannel>("MANUAL");
  const [categoryId, setCategoryId] = React.useState<string | null>(origin?.category?.id ?? null);
  const [assigneeId, setAssigneeId] = React.useState<string | null>(null);
  const [tags, setTags] = React.useState<string[]>([]);
  const [dueAt, setDueAt] = React.useState("");
  const [files, setFiles] = React.useState<File[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<unknown>(null);
  const editorRef = React.useRef<RichTextEditorHandle>(null);
  const options = useOrganizationOptions(organizationId);

  const contactId = contactChoice === undefined ? (options.data?.contacts.find((c) => c.isPrimary)?.id ?? null) : contactChoice;
  const setOrganizationId = (next: string | null) => {
    setOrganizationIdState(next);
    // Kundenwechsel: Ansprechpartner und Vertrag wieder automatisch bestimmen.
    setContactChoice(undefined);
    setContractId(undefined);
  };

  const defaultContract = options.data?.contracts.find((c) => c.isDefault);
  const pending: PendingFile[] = files.map((f, i) => ({ key: `${f.name}-${i}`, name: f.name, size: f.size, status: "done" }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!organizationId) return setError(new Error("Bitte einen Kunden auswählen."));
    if (!descriptionHtml.trim()) return setError(new Error("Bitte das Anliegen beschreiben."));
    setBusy(true);
    setError(null);
    try {
      const body: CreateTicketInput = {
        subject,
        descriptionHtml,
        organizationId,
        contactId,
        assigneeId,
        priority,
        channel,
        categoryId,
        contractId,
        tags,
        dueAt: fromLocalInputValue(dueAt),
        ...(origin ? { followUpOfTicketId: origin.id } : {}),
      };
      const created = await apiFetch<{ id: string; number: number; firstCommentId: string }>("/api/v1/tickets", { method: "POST", body });
      let failed = 0;
      for (const file of files) {
        const form = new FormData();
        form.set("file", file);
        form.set("ticketId", created.id);
        form.set("commentId", created.firstCommentId);
        await apiFetch("/api/v1/attachments", { method: "POST", body: form }).catch(() => failed++);
      }
      invalidateTicket(qc);
      if (failed) toast.warning(`Ticket #${created.number} angelegt, ${failed} Anhang/Anhänge konnten nicht hochgeladen werden.`);
      else toast.success(`Ticket #${created.number} angelegt`);
      router.push(`/tickets/${created.number}`);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <div className="scroll-thin h-full overflow-y-auto">
      <form onSubmit={submit} className="mx-auto grid max-w-5xl gap-6 px-5 py-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="min-w-0">
          <h1 className="mb-4 text-[18px] font-semibold tracking-tight">{origin ? `Folgeticket zu #${origin.number}` : "Neues Ticket"}</h1>
          <div className="space-y-4 rounded-lg border border-line bg-surface p-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label>Kunde</Label>
                <Picker
                  label="Kunde"
                  placeholder="Kunde auswählen"
                  searchPlaceholder="Kunde suchen …"
                  options={meta.data?.organizations.map((o) => ({ value: o.id, label: o.name })) ?? []}
                  value={organizationId}
                  onChange={setOrganizationId}
                  disabled={Boolean(origin)}
                />
              </div>
              <div>
                <Label>Ansprechpartner</Label>
                <Picker
                  label="Ansprechpartner"
                  placeholder={organizationId ? "Kein Ansprechpartner" : "Zuerst Kunde wählen"}
                  options={options.data?.contacts.map((c) => ({ value: c.id, label: c.name, hint: c.email ?? undefined })) ?? []}
                  value={contactId}
                  onChange={setContactChoice}
                  clearable
                  disabled={!organizationId}
                />
              </div>
            </div>
            <Field label="Betreff">
              <Input value={subject} onChange={(e) => setSubject(e.target.value)} required minLength={3} maxLength={250} placeholder="Kurze Zusammenfassung des Anliegens" />
            </Field>
            <div>
              <Label>Beschreibung</Label>
              <div className="rounded-md border border-line-strong bg-surface focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25">
                <RichTextEditor
                  ref={editorRef}
                  ariaLabel="Beschreibung"
                  placeholder="Was meldet der Kunde? Fehlermeldungen, betroffene Systeme, bisherige Schritte …"
                  onChange={setDescriptionHtml}
                  minHeight={180}
                  footer={<AttachButton onFiles={(added) => setFiles((prev) => [...prev, ...added])} />}
                />
                <PendingFileChips files={pending} onRemove={(f) => setFiles((prev) => prev.filter((file, i) => `${file.name}-${i}` !== f.key))} />
              </div>
            </div>
          </div>
          <ErrorNote error={error} className="mt-3" />
          <div className="mt-4 flex items-center gap-2">
            <Button type="submit" variant="primary" disabled={busy}>
              {busy ? "Wird angelegt …" : "Ticket anlegen"}
            </Button>
            <Button variant="ghost" onClick={() => router.back()} disabled={busy}>
              Abbrechen
            </Button>
          </div>
        </div>

        <aside className="space-y-3 lg:pt-11">
          <div>
            <Label>Priorität</Label>
            <Picker
              label="Priorität"
              options={[...PRIORITY_ORDER].reverse().map((p) => ({ value: p, label: PRIORITY_LABEL[p], icon: <PriorityMark priority={p} withLabel={false} /> }))}
              value={priority}
              onChange={(v) => v && setPriority(v as TicketPriority)}
            />
          </div>
          <div>
            <Label>Bearbeiter</Label>
            <Picker
              label="Bearbeiter"
              placeholder="Nicht zugewiesen"
              options={meta.data?.users.map((u) => ({ value: u.id, label: u.id === meta.data?.me.id ? `${u.name} (ich)` : u.name })) ?? []}
              value={assigneeId}
              onChange={setAssigneeId}
              clearable
            />
          </div>
          <div>
            <Label>Kategorie</Label>
            <Picker
              label="Kategorie"
              placeholder="Keine Kategorie"
              options={[
                ...(meta.data?.categories.map((c) => ({ value: c.id, label: c.name })) ?? []),
                // Vom Ursprungsticket übernommene, inzwischen deaktivierte Kategorie sichtbar halten.
                ...(origin?.category && !meta.data?.categories.some((c) => c.id === origin.category!.id) ? [{ value: origin.category.id, label: origin.category.name }] : []),
              ]}
              value={categoryId}
              onChange={setCategoryId}
              clearable
            />
          </div>
          <div>
            <Label>Eingangskanal</Label>
            <Picker label="Eingangskanal" options={CHANNELS.map((c) => ({ value: c, label: CHANNEL_LABEL[c] }))} value={channel} onChange={(v) => v && setChannel(v as UserChannel)} />
          </div>
          <div>
            <Label>Supportvertrag</Label>
            <Picker
              label="Supportvertrag"
              placeholder={!organizationId ? "Zuerst Kunde wählen" : defaultContract && contractId === undefined ? `${defaultContract.name} (Standard)` : "Kein Vertrag"}
              options={options.data?.contracts.map((c) => ({ value: c.id, label: c.name, hint: c.isDefault ? "Standardvertrag" : undefined })) ?? []}
              value={contractId ?? null}
              onChange={(v) => setContractId(v)}
              clearable
              disabled={!organizationId}
            />
          </div>
          <div>
            <Label>Tags</Label>
            <Picker
              multiple
              label="Tags"
              placeholder="Tags hinzufügen"
              searchPlaceholder="Tag suchen oder anlegen …"
              options={[...new Set([...(meta.data?.tags ?? []), ...tags])].map((t) => ({ value: t, label: t }))}
              value={tags}
              onChange={setTags}
              onCreate={(text) => {
                const name = text.toLowerCase().replace(/\s+/g, "-");
                if (/^[\p{L}\p{N}][\p{L}\p{N}_\-.]*$/u.test(name)) setTags((prev) => [...new Set([...prev, name])]);
                else toast.error("Tags dürfen nur Buchstaben, Ziffern, Punkt, Binde- und Unterstrich enthalten.");
              }}
              renderValue={(selected) =>
                selected.length ? (
                  <span className="flex flex-wrap gap-1">
                    {selected.map((s) => (
                      <TagChip key={s.value} name={s.label} />
                    ))}
                  </span>
                ) : (
                  "Tags hinzufügen"
                )
              }
              className="h-auto min-h-8 py-1"
            />
          </div>
          <Field label="Fällig am" hint="Optional: fester Termin unabhängig von der SLA.">
            <Input type="datetime-local" value={dueAt} onChange={(e) => setDueAt(e.target.value)} />
          </Field>
        </aside>
      </form>
    </div>
  );
}
