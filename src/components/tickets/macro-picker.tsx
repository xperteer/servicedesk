"use client";

import { Command } from "cmdk";
import { Lock, MessageSquareReply, Pencil, Plus, Search, Settings2, Trash2, Users, Zap } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { RichTextEditor } from "@/components/common/editor";
import { Picker } from "@/components/common/picker";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Checkbox, Field, Input, NativeSelect } from "@/components/ui/input";
import { ErrorNote, Kbd, Skeleton } from "@/components/ui/misc";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/overlays";
import type { TicketPriority } from "@/generated/prisma/enums";
import { useDeleteMacro, useMacros, useSaveMacro, type MacroDto } from "@/lib/client/automation";
import { useReplyTemplates } from "@/lib/client/mail";
import { useCan, useMeta } from "@/lib/client/queries";
import { PRIORITY_LABEL, PRIORITY_ORDER, STATUS_LABEL } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { AUTOMATION_PLACEHOLDERS } from "@/modules/automation/labels";
import { MACRO_STATUSES, type MacroActions, type MacroInput } from "@/modules/automation/schemas";

/**
 * Makros im Ticket: durchsuchbare Auswahl (Schaltfläche „Makro“, Taste M, Befehlspalette) und die Pflege eigener bzw.
 * – für Administratoren – geteilter Makros. Ein Makro sendet nie etwas: Texte kommen als Entwurf in den Editor.
 */

type Actions = NonNullable<MacroDto["actions"]>;

/** Kurzbeschreibung der Aktionen eines Makros (für Auswahl und Liste). */
export function describeMacro(actions: Actions | null, names: { category: (id: string) => string | undefined; user: (id: string) => string | undefined }): string {
  if (!actions) return "ungültig – bitte neu speichern";
  const parts: string[] = [];
  if (actions.text) parts.push(actions.text.kind === "PUBLIC_REPLY" ? "Antwort-Entwurf" : "Notiz-Entwurf");
  if (actions.status) parts.push(`Status „${STATUS_LABEL[actions.status]}“`);
  if (actions.priority) parts.push(`Priorität „${PRIORITY_LABEL[actions.priority]}“`);
  if (actions.setCategory) parts.push(actions.categoryId ? `Kategorie „${names.category(actions.categoryId) ?? "?"}“` : "Kategorie entfernen");
  if (actions.addTags.length) parts.push(`+ ${actions.addTags.join(", ")}`);
  if (actions.removeTags.length) parts.push(`− ${actions.removeTags.join(", ")}`);
  if (actions.assignee) parts.push(actions.assignee.mode === "ME" ? "mir zuweisen" : actions.assignee.mode === "NONE" ? "Zuweisung entfernen" : `an ${names.user(actions.assignee.userId ?? "") ?? "?"}`);
  return parts.join(" · ");
}

function useNames() {
  const meta = useMeta();
  return React.useMemo(
    () => ({
      category: (id: string) => meta.data?.categories.find((c) => c.id === id)?.name,
      user: (id: string) => meta.data?.users.find((u) => u.id === id)?.name,
    }),
    [meta.data],
  );
}

/** Auswahl eines Makros – als Dialog (auf dem Smartphone bildschirmfüllend), mit Suche und Pfeiltasten. */
export function MacroPicker({ open, onOpenChange, onPick, disabled }: { open: boolean; onOpenChange: (open: boolean) => void; onPick: (macro: MacroDto) => void; disabled?: boolean }) {
  const macros = useMacros({ enabled: open });
  const names = useNames();
  const [query, setQuery] = React.useState("");
  const [manage, setManage] = React.useState(false);
  const q = query.trim().toLowerCase();
  const list = (macros.data ?? []).filter((m) => !q || m.name.toLowerCase().includes(q) || (m.description ?? "").toLowerCase().includes(q));
  const groups = [
    { heading: "Geteilt", items: list.filter((m) => m.shared) },
    { heading: "Persönlich", items: list.filter((m) => !m.shared) },
  ].filter((g) => g.items.length);
  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          onOpenChange(next);
          if (!next) setQuery("");
        }}
      >
        <DialogContent title="Makro anwenden" description="Feldänderungen werden sofort gespeichert; Texte kommen nur als Entwurf in den Editor.">
          <Command shouldFilter={false} loop label="Makro suchen">
            <div className="flex items-center gap-2 rounded-md border border-line-strong px-2.5 focus-within:border-accent">
              <Search className="size-4 shrink-0 text-ink-3" />
              <Command.Input autoFocus value={query} onValueChange={setQuery} placeholder="Makro suchen …" aria-label="Makro suchen" className="h-9 min-w-0 flex-1 bg-transparent outline-none placeholder:text-ink-3 pointer-coarse:h-11" />
            </div>
            <Command.List className="mt-2 max-h-[50vh] overflow-y-auto max-sm:max-h-none">
              {macros.isLoading ? <Skeleton className="h-16" /> : null}
              {macros.isSuccess && list.length === 0 ? (
                <Command.Empty className="px-2 py-6 text-center text-ink-2">{macros.data.length ? `Kein Makro passt zu „${query}“.` : "Noch keine Makros. Legen Sie unter „Makros verwalten“ das erste an."}</Command.Empty>
              ) : null}
              {groups.map((g) => (
                <Command.Group key={g.heading} heading={g.heading} className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-1.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-ink-3">
                  {g.items.map((m) => (
                    <Command.Item
                      key={m.id}
                      value={m.id}
                      disabled={disabled || !m.actions}
                      onSelect={() => {
                        onPick(m);
                        onOpenChange(false);
                        setQuery("");
                      }}
                      className="flex min-h-11 cursor-pointer items-start gap-2.5 rounded-md px-2 py-1.5 data-[disabled=true]:opacity-50 data-[selected=true]:bg-surface-2 pointer-coarse:min-h-14"
                    >
                      <Zap className="mt-0.5 size-4 shrink-0 text-accent" />
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium">{m.name}</span>
                        <span className="block text-[12px] text-ink-3">{m.description || describeMacro(m.actions, names)}</span>
                      </span>
                    </Command.Item>
                  ))}
                </Command.Group>
              ))}
            </Command.List>
          </Command>
          <div className="mt-3 flex items-center justify-between gap-2 border-t border-line pt-2.5 text-[12px] text-ink-3">
            <span className="max-sm:hidden">
              <Kbd>↑</Kbd> <Kbd>↓</Kbd> wählen · <Kbd>Enter</Kbd> anwenden
            </span>
            <Button variant="ghost" size="sm" onClick={() => setManage(true)}>
              <Settings2 /> Makros verwalten
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <MacroManagerDialog open={manage} onOpenChange={setManage} />
    </>
  );
}

// ───────────────────────────── Pflege ─────────────────────────────

/** Eingabe einer Tag-Liste als kommagetrennter Text. */
function TagListInput({ values, onChange, label, placeholder }: { values: string[]; onChange: (v: string[]) => void; label: string; placeholder: string }) {
  const [text, setText] = React.useState(values.join(", "));
  return (
    <Input
      aria-label={label}
      value={text}
      placeholder={placeholder}
      onChange={(e) => {
        setText(e.target.value);
        onChange(e.target.value.split(/[,;\s]+/).map((v) => v.trim().toLowerCase()).filter(Boolean));
      }}
    />
  );
}

type MacroFormState = {
  name: string;
  description: string;
  shared: boolean;
  isActive: boolean;
  textKind: "" | "PUBLIC_REPLY" | "INTERNAL_NOTE";
  templateId: string;
  bodyHtml: string;
  status: string;
  priority: string;
  /** "": unverändert, "__none__": entfernen, sonst Kategorie-ID */
  category: string;
  addTags: string[];
  removeTags: string[];
  /** "": unverändert, ME, NONE, USER */
  assigneeMode: string;
  assigneeId: string | null;
};

function initialMacro(macro?: MacroDto): MacroFormState {
  const a = macro?.actions;
  return {
    name: macro?.name ?? "",
    description: macro?.description ?? "",
    shared: macro?.shared ?? false,
    isActive: macro?.isActive ?? true,
    textKind: a?.text?.kind ?? "",
    templateId: a?.text?.templateId ?? "",
    bodyHtml: a?.text?.bodyHtml ?? "",
    status: a?.status ?? "",
    priority: a?.priority ?? "",
    category: a?.setCategory ? (a.categoryId ?? "__none__") : "",
    addTags: a?.addTags ?? [],
    removeTags: a?.removeTags ?? [],
    assigneeMode: a?.assignee?.mode ?? "",
    assigneeId: a?.assignee?.userId ?? null,
  };
}

function toActions(f: MacroFormState): MacroActions {
  return {
    text: f.textKind ? { kind: f.textKind, bodyHtml: f.templateId ? "" : f.bodyHtml, templateId: f.templateId || null } : null,
    status: (f.status || null) as MacroActions["status"],
    priority: (f.priority || null) as TicketPriority | null,
    setCategory: f.category !== "",
    categoryId: f.category && f.category !== "__none__" ? f.category : null,
    addTags: f.addTags,
    removeTags: f.removeTags,
    assignee: f.assigneeMode ? { mode: f.assigneeMode as "ME" | "USER" | "NONE", userId: f.assigneeMode === "USER" ? f.assigneeId : null } : null,
  };
}

function MacroForm({ macro, onDone }: { macro?: MacroDto; onDone: () => void }) {
  const meta = useMeta();
  const templates = useReplyTemplates();
  const canShare = useCan("automation.manage");
  const [form, setFormState] = React.useState(() => initialMacro(macro));
  const set = (patch: Partial<MacroFormState>) => setFormState((f) => ({ ...f, ...patch }));
  const save = useSaveMacro();
  const submit = () => {
    const body: MacroInput = { name: form.name.trim(), description: form.description.trim() || null, shared: form.shared, isActive: form.isActive, actions: toActions(form) };
    save.mutate({ id: macro?.id, macro: body }, { onSuccess: () => { toast.success(macro ? "Makro gespeichert" : "Makro angelegt"); onDone(); } });
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="space-y-3"
      aria-label="Makro bearbeiten"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name">
          <Input value={form.name} onChange={(e) => set({ name: e.target.value })} required minLength={2} maxLength={80} autoFocus />
        </Field>
        <Field label="Beschreibung (optional)">
          <Input value={form.description} onChange={(e) => set({ description: e.target.value })} maxLength={300} />
        </Field>
      </div>
      <fieldset className="rounded-lg border border-line p-3">
        <legend className="px-1 font-semibold">Text als Entwurf</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          <NativeSelect aria-label="Art des Textes" value={form.textKind} onChange={(e) => set({ textKind: e.target.value as MacroFormState["textKind"] })}>
            <option value="">Kein Text</option>
            <option value="PUBLIC_REPLY">Öffentliche Antwort (Entwurf)</option>
            <option value="INTERNAL_NOTE">Interne Notiz (Entwurf)</option>
          </NativeSelect>
          {form.textKind ? (
            <NativeSelect aria-label="Antwortvorlage" value={form.templateId} onChange={(e) => set({ templateId: e.target.value })}>
              <option value="">Eigener Text</option>
              {templates.data?.map((t) => (
                <option key={t.id} value={t.id}>
                  Vorlage: {t.name}
                </option>
              ))}
            </NativeSelect>
          ) : null}
        </div>
        {form.textKind && !form.templateId ? (
          <div className={cn("mt-2 rounded-md border", form.textKind === "INTERNAL_NOTE" ? "border-note-line bg-note" : "border-line-strong")}>
            <RichTextEditor ariaLabel="Text des Makros" initialHtml={form.bodyHtml} onChange={(bodyHtml) => set({ bodyHtml })} minHeight={72} placeholder="Text, der in den Editor eingefügt wird" />
          </div>
        ) : null}
        {form.textKind ? <p className="mt-1 text-[11px] text-ink-3">Gesendet wird nichts: Der Text erscheint im Editor und muss selbst abgeschickt werden. Platzhalter: {AUTOMATION_PLACEHOLDERS.join(" ")}</p> : null}
      </fieldset>
      <fieldset className="grid gap-2 rounded-lg border border-line p-3 sm:grid-cols-2">
        <legend className="px-1 font-semibold">Felder setzen</legend>
        <Field label="Status">
          <NativeSelect value={form.status} onChange={(e) => set({ status: e.target.value })}>
            <option value="">unverändert</option>
            {MACRO_STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Priorität">
          <NativeSelect value={form.priority} onChange={(e) => set({ priority: e.target.value })}>
            <option value="">unverändert</option>
            {[...PRIORITY_ORDER].reverse().map((p) => (
              <option key={p} value={p}>
                {PRIORITY_LABEL[p]}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Kategorie">
          <NativeSelect value={form.category} onChange={(e) => set({ category: e.target.value })}>
            <option value="">unverändert</option>
            <option value="__none__">Kategorie entfernen</option>
            {meta.data?.categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Bearbeiter">
          <NativeSelect value={form.assigneeMode} onChange={(e) => set({ assigneeMode: e.target.value })}>
            <option value="">unverändert</option>
            <option value="ME">Mir zuweisen (wer das Makro anwendet)</option>
            <option value="USER">Bestimmte Person</option>
            <option value="NONE">Zuweisung entfernen</option>
          </NativeSelect>
        </Field>
        {form.assigneeMode === "USER" ? (
          <Field label="Person" className="sm:col-span-2">
            <Picker label="Person" placeholder="Mitarbeiter wählen" options={meta.data?.users.map((u) => ({ value: u.id, label: u.name })) ?? []} value={form.assigneeId} onChange={(v) => set({ assigneeId: v })} />
          </Field>
        ) : null}
        <Field label="Tags hinzufügen">
          <TagListInput label="Tags hinzufügen" values={form.addTags} onChange={(addTags) => set({ addTags })} placeholder="rueckfrage" />
        </Field>
        <Field label="Tags entfernen">
          <TagListInput label="Tags entfernen" values={form.removeTags} onChange={(removeTags) => set({ removeTags })} placeholder="neu" />
        </Field>
      </fieldset>
      <div className="flex flex-wrap gap-x-5 gap-y-1.5">
        {canShare ? (
          <label className="flex items-center gap-2">
            <Checkbox checked={form.shared} onChange={(e) => set({ shared: e.target.checked })} /> Für alle Mitarbeiter (geteilt)
          </label>
        ) : null}
        <label className="flex items-center gap-2">
          <Checkbox checked={form.isActive} onChange={(e) => set({ isActive: e.target.checked })} /> Aktiv (in der Auswahl sichtbar)
        </label>
      </div>
      <ErrorNote error={save.error} />
      <DialogFooter>
        <Button variant="ghost" onClick={onDone}>
          Abbrechen
        </Button>
        <Button type="submit" variant="primary" disabled={save.isPending || form.name.trim().length < 2}>
          {macro ? "Makro speichern" : "Makro anlegen"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Liste eigener und geteilter Makros mit Anlegen, Bearbeiten und Löschen – im Dialog oder in der Verwaltung. */
export function MacroManager() {
  const macros = useMacros({ all: true });
  const names = useNames();
  const remove = useDeleteMacro();
  const confirm = useConfirm();
  const [editing, setEditing] = React.useState<{ macro?: MacroDto } | null>(null);
  if (editing) return <MacroForm macro={editing.macro} onDone={() => setEditing(null)} />;
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="text-[12px] text-ink-2">Persönliche Makros sehen nur Sie; geteilte pflegen Administratoren.</p>
        <Button variant="primary" size="sm" onClick={() => setEditing({})}>
          <Plus /> Makro anlegen
        </Button>
      </div>
      <ErrorNote error={macros.error} />
      {macros.isLoading ? <Skeleton className="h-16" /> : null}
      {macros.isSuccess && macros.data.length === 0 ? <p className="py-6 text-center text-ink-2">Noch keine Makros.</p> : null}
      <ul className="divide-y divide-line rounded-lg border border-line">
        {macros.data?.map((m) => (
          <li key={m.id} className={cn("flex items-start gap-2 px-3 py-2", !m.isActive && "text-ink-3")}>
            <span className="mt-0.5 shrink-0 text-ink-3" title={m.shared ? "Geteilt" : "Persönlich"}>
              {m.shared ? <Users className="size-4" /> : <Lock className="size-4" />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-medium">
                {m.name}
                {!m.isActive ? <span className="ml-2 text-[12px] font-normal">inaktiv</span> : null}
              </span>
              <span className="block text-[12px] text-ink-3">{describeMacro(m.actions, names)}</span>
            </span>
            {m.canEdit ? (
              <span className="flex shrink-0 gap-0.5">
                <Button variant="ghost" size="icon-sm" onClick={() => setEditing({ macro: m })} aria-label={`Makro „${m.name}“ bearbeiten`}>
                  <Pencil />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Makro „${m.name}“ löschen`}
                  onClick={async () => {
                    if (await confirm({ title: `Makro „${m.name}“ löschen?`, confirmLabel: "Makro löschen", danger: true })) remove.mutate(m.id);
                  }}
                >
                  <Trash2 />
                </Button>
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      <p className="mt-2 flex items-center gap-1.5 text-[11px] text-ink-3">
        <MessageSquareReply className="size-3.5" /> Makros senden nie selbst – Antworttexte landen als Entwurf im Editor.
      </p>
    </div>
  );
}

export function MacroManagerDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Makros verwalten" description="Benannte Abfolgen von Aktionen für wiederkehrende Fälle." wide>
        {open ? <MacroManager /> : null}
      </DialogContent>
    </Dialog>
  );
}
