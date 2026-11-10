"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { GripVertical, MoreHorizontal, Plus, Sparkles } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input, NativeSelect } from "@/components/ui/input";
import { ErrorNote } from "@/components/ui/misc";
import { Dialog, DialogContent, DialogFooter, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/overlays";
import { apiFetch } from "@/lib/client/api";
import { qk, showError, useMeta, type TicketDto } from "@/lib/client/queries";
import { formatDate, fromLocalInputValue, toLocalInputValue } from "@/lib/format";
import { cn, type Serialized } from "@/lib/utils";
import type { AnalysisSource } from "@/modules/ai/analysis";
import type { TaskList, TaskSuggestion } from "@/modules/tickets/tasks";
import { SidebarSection } from "./sidebar-state";

/**
 * Aufgaben eines Tickets (docs/AUFGABEN.md): interne Checkliste in der linken Spalte – abhaken, hinzufügen, per Ziehen
 * sortieren, bearbeiten (Text, Zuweisung, Fälligkeit). „Vorschlag mit KI“ öffnet ein Auswahlfenster mit Checkboxen.
 */

type TaskListDto = Serialized<TaskList>;
type TaskDto = TaskListDto["tasks"][number];
type SuggestionDto = { tasks: TaskSuggestion[]; sources: AnalysisSource[] };

const TITLE_MAX = 200;
const tasksKey = (n: number) => ["ticket-tasks", String(n)] as const;

export function useTicketTasks(ticketNumber: number, enabled = true) {
  return useQuery({ queryKey: tasksKey(ticketNumber), queryFn: () => apiFetch<TaskListDto>(`/api/v1/tickets/${ticketNumber}/tasks`), enabled });
}

function useTaskMutations(ticketNumber: number) {
  const qc = useQueryClient();
  // Aufgaben ändern das Ticket selbst nicht: nur Aufgaben, Verlauf („hat … erledigt“) und das Abzeichen der Listen neu laden.
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: tasksKey(ticketNumber) });
    void qc.invalidateQueries({ queryKey: qk.timeline(ticketNumber) });
    void qc.invalidateQueries({ queryKey: ["tickets"] });
  };
  const add = useMutation({
    mutationFn: (tasks: { title: string; note?: string | null; source?: "MANUAL" | "AI" }[]) => apiFetch(`/api/v1/tickets/${ticketNumber}/tasks`, { method: "POST", body: { tasks } }),
    onSuccess: refresh,
    onError: showError,
  });
  const update = useMutation({
    mutationFn: ({ id, ...patch }: { id: string; title?: string; done?: boolean; assigneeId?: string | null; dueAt?: string | null }) => apiFetch(`/api/v1/tasks/${id}`, { method: "PATCH", body: patch }),
    // Abhaken sofort anzeigen, nicht erst nach der Antwort des Servers.
    onMutate: async ({ id, done }) => {
      if (done === undefined) return;
      await qc.cancelQueries({ queryKey: tasksKey(ticketNumber) });
      qc.setQueryData<TaskListDto>(tasksKey(ticketNumber), (old) => {
        if (!old) return old;
        const tasks = old.tasks.map((t) => (t.id === id ? { ...t, done } : t));
        return { ...old, tasks, open: tasks.filter((t) => !t.done).length };
      });
    },
    onSettled: refresh,
    onError: showError,
  });
  const remove = useMutation({ mutationFn: (id: string) => apiFetch(`/api/v1/tasks/${id}`, { method: "DELETE" }), onSuccess: refresh, onError: showError });
  const reorder = useMutation({ mutationFn: (ids: string[]) => apiFetch(`/api/v1/tickets/${ticketNumber}/tasks/order`, { method: "PUT", body: { ids } }), onSettled: refresh, onError: showError });
  return { add, update, remove, reorder };
}

function TaskEditDialog({ task, ticketNumber, onClose }: { task: TaskDto; ticketNumber: number; onClose: () => void }) {
  const users = useMeta().data?.users ?? [];
  const { update } = useTaskMutations(ticketNumber);
  const [form, setForm] = React.useState({ title: task.title, assigneeId: task.assignee?.id ?? "", dueAt: task.dueAt ? toLocalInputValue(task.dueAt).slice(0, 10) : "" });
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        update.mutate(
          { id: task.id, title: form.title.trim(), assigneeId: form.assigneeId || null, dueAt: form.dueAt ? fromLocalInputValue(`${form.dueAt}T17:00`) : null },
          { onSuccess: () => onClose() },
        );
      }}
    >
      <Field label="Aufgabe">
        <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required minLength={2} maxLength={TITLE_MAX} autoFocus />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Zugewiesen an">
          <NativeSelect value={form.assigneeId} onChange={(e) => setForm({ ...form, assigneeId: e.target.value })} aria-label="Zugewiesen an">
            <option value="">– niemand –</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Fällig am">
          <Input type="date" value={form.dueAt} onChange={(e) => setForm({ ...form, dueAt: e.target.value })} />
        </Field>
      </div>
      {task.note ? <p className="text-[12px] text-ink-3">Begründung der KI: {task.note}</p> : null}
      <ErrorNote error={update.error} />
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Abbrechen
        </Button>
        <Button type="submit" variant="primary" disabled={update.isPending}>
          Aufgabe speichern
        </Button>
      </DialogFooter>
    </form>
  );
}

function sourceHref(s: AnalysisSource): string {
  return s.kind === "ticket" ? `/tickets/${s.number}` : `/knowledge/${s.number}`;
}

/** Auswahlfenster für den KI-Vorschlag: alle Schritte vorausgewählt, Text änderbar. */
function SuggestionDialog({ ticketNumber, data, onClose }: { ticketNumber: number; data: SuggestionDto; onClose: () => void }) {
  const { add } = useTaskMutations(ticketNumber);
  const [rows, setRows] = React.useState(() => data.tasks.map((t) => ({ ...t, checked: true })));
  const chosen = rows.filter((r) => r.checked && r.title.trim().length >= 2);
  const sourceOf = (ref: string) => data.sources.find((s) => s.ref === ref);
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate(
          chosen.map((r) => ({ title: r.title.trim().slice(0, TITLE_MAX), note: r.reason || null, source: "AI" as const })),
          {
            onSuccess: () => {
              toast.success(`${chosen.length} Aufgabe${chosen.length === 1 ? "" : "n"} übernommen`);
              onClose();
            },
          },
        );
      }}
    >
      {rows.length === 0 ? (
        <p className="text-ink-2">Die KI hat keine weiteren Schritte gefunden.</p>
      ) : (
        <ul className="space-y-2" aria-label="Vorgeschlagene Aufgaben">
          {rows.map((r, i) => (
            <li key={i} className={cn("flex gap-2 rounded-md border px-2.5 py-2", r.checked ? "border-line-strong" : "border-line opacity-60")}>
              <Checkbox
                className="mt-1.5"
                aria-label={`„${r.title}“ übernehmen`}
                checked={r.checked}
                onChange={(e) => setRows((prev) => prev.map((p, j) => (j === i ? { ...p, checked: e.target.checked } : p)))}
              />
              <span className="min-w-0 flex-1">
                <Input aria-label={`Aufgabe ${i + 1}`} value={r.title} maxLength={TITLE_MAX} onChange={(e) => setRows((prev) => prev.map((p, j) => (j === i ? { ...p, title: e.target.value } : p)))} className="h-8" />
                <span className="mt-1 block text-[12px] text-ink-3">
                  {r.reason}
                  {r.sourceRefs.map((ref) => {
                    const s = sourceOf(ref);
                    return s ? (
                      <Link key={ref} href={sourceHref(s)} target="_blank" className="ml-1.5 text-accent hover:underline" title={s.title}>
                        {s.kind === "ticket" ? `#${s.number}` : `Artikel ${s.number}`}
                      </Link>
                    ) : null;
                  })}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
      <ErrorNote error={add.error} />
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Verwerfen
        </Button>
        <Button type="submit" variant="primary" disabled={chosen.length === 0 || add.isPending}>
          {chosen.length === 1 ? "1 Aufgabe übernehmen" : `${chosen.length} Aufgaben übernehmen`}
        </Button>
      </DialogFooter>
    </form>
  );
}

function TaskRow({
  task,
  ticketNumber,
  disabled,
  onEdit,
  drag,
  now,
}: {
  now: number;
  task: TaskDto;
  ticketNumber: number;
  disabled: boolean;
  onEdit: () => void;
  drag: { onDragStart: () => void; onDragOver: (e: React.DragEvent) => void; onDrop: () => void; dragging: boolean };
}) {
  const { update, remove } = useTaskMutations(ticketNumber);
  const overdue = !task.done && task.dueAt && new Date(task.dueAt).getTime() < now;
  return (
    <li
      className={cn("group flex items-start gap-1.5 rounded px-1 py-0.5 hover:bg-surface-2", drag.dragging && "opacity-40")}
      draggable={!disabled}
      onDragStart={drag.onDragStart}
      onDragOver={drag.onDragOver}
      onDrop={drag.onDrop}
      data-testid="task-row"
    >
      {!disabled ? <GripVertical className="mt-1 size-3.5 shrink-0 cursor-grab text-ink-3 opacity-0 group-hover:opacity-100" aria-hidden /> : null}
      <Checkbox className="mt-1" aria-label={task.done ? `„${task.title}“ wieder öffnen` : `„${task.title}“ erledigt`} checked={task.done} disabled={disabled} onChange={(e) => update.mutate({ id: task.id, done: e.target.checked })} />
      <span className="min-w-0 flex-1 text-[13px]">
        <span className={cn("wrap-anywhere", task.done && "text-ink-3 line-through")} title={task.note ?? undefined}>
          {task.title}
        </span>
        {task.assignee || task.dueAt || (task.done && task.doneBy) ? (
          <span className="block text-[11px] text-ink-3">
            {task.done && task.doneBy ? `erledigt von ${task.doneBy.name}` : [task.assignee?.name, task.dueAt ? `fällig ${formatDate(task.dueAt)}` : null].filter(Boolean).join(" · ")}
            {overdue ? <span className="ml-1 font-medium text-danger">überfällig</span> : null}
          </span>
        ) : null}
      </span>
      {!disabled ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="size-6 opacity-0 group-hover:opacity-100 focus-visible:opacity-100" aria-label={`Aktionen für „${task.title}“`}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={onEdit}>Bearbeiten, zuweisen, Fälligkeit …</DropdownMenuItem>
            <DropdownMenuItem danger onSelect={() => remove.mutate(task.id)}>
              Löschen
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </li>
  );
}

/** Abschnitt „Aufgaben“ in der linken Spalte des Tickets. */
export function TaskSection({ ticket, canWrite }: { ticket: TicketDto; canWrite: boolean }) {
  const meta = useMeta();
  const list = useTicketTasks(ticket.number);
  const { add, reorder } = useTaskMutations(ticket.number);
  const disabled = !canWrite || ticket.status === "CLOSED" || ticket.deletedAt !== null;
  const [draft, setDraft] = React.useState("");
  const [showDone, setShowDone] = React.useState(false);
  const [editing, setEditing] = React.useState<TaskDto | null>(null);
  const [suggestion, setSuggestion] = React.useState<SuggestionDto | null>(null);
  const [dragId, setDragId] = React.useState<string | null>(null);
  // Bezug für „überfällig“ – beim Öffnen des Tickets.
  const [now] = React.useState(() => Date.now());
  const suggest = useMutation({
    mutationFn: () => apiFetch<SuggestionDto>(`/api/v1/tickets/${ticket.number}/tasks/suggestions`, { method: "POST" }),
    onSuccess: setSuggestion,
    onError: showError,
  });
  const tasks = list.data?.tasks ?? [];
  const open = tasks.filter((t) => !t.done);
  const done = tasks.filter((t) => t.done);
  const total = tasks.length;
  const aiAvailable = Boolean(meta.data?.ai.llm);

  const dropOn = (targetId: string) => {
    if (!dragId || dragId === targetId) return setDragId(null);
    const ids = tasks.map((t) => t.id).filter((x) => x !== dragId);
    ids.splice(ids.indexOf(targetId), 0, dragId);
    setDragId(null);
    reorder.mutate(ids);
  };
  const row = (t: TaskDto) => (
    <TaskRow
      key={t.id}
      task={t}
      now={now}
      ticketNumber={ticket.number}
      disabled={disabled}
      onEdit={() => setEditing(t)}
      drag={{ onDragStart: () => setDragId(t.id), onDragOver: (e) => dragId && e.preventDefault(), onDrop: () => dropOn(t.id), dragging: dragId === t.id }}
    />
  );

  if (disabled && total === 0) return null;
  return (
    <SidebarSection
      name="tasks"
      title="Aufgaben"
      testId="task-section"
      badge={
        total ? (
          <span className={cn("tnum ml-1.5 text-[12px] font-normal", open.length === 0 ? "text-ok" : "text-ink-3")}>
            {done.length}/{total}
          </span>
        ) : null
      }
      summary={total === 0 ? "keine" : open.length === 0 ? "alle erledigt" : open[0]!.title}
      action={
        !disabled && aiAvailable ? (
          <Button variant="ghost" size="sm" className="h-6 px-1.5 text-[12px]" disabled={suggest.isPending} onClick={() => suggest.mutate()} title="Nächste Arbeitsschritte aus dem Ticket, ähnlichen Tickets und Wissensartikeln vorschlagen – Sie wählen aus.">
            <Sparkles className="size-3.5" aria-hidden /> {suggest.isPending ? "Wird erstellt …" : "Vorschlag mit KI"}
          </Button>
        ) : null
      }
    >
      <div className="space-y-1.5">
      {total ? (
        <div className="h-1 overflow-hidden rounded-full bg-surface-2" aria-hidden>
          <div className={cn("h-full rounded-full transition-[width]", open.length === 0 ? "bg-ok" : "bg-accent")} style={{ width: `${Math.round((done.length / total) * 100)}%` }} />
        </div>
      ) : null}
      <ErrorNote error={list.error} />
      {open.length ? <ul className="-mx-1 space-y-0.5">{open.map(row)}</ul> : null}
      {done.length ? (
        <>
          <button type="button" className="text-[12px] text-ink-3 hover:text-ink" onClick={() => setShowDone((v) => !v)} aria-expanded={showDone}>
            {showDone ? "Erledigte ausblenden" : `${done.length} erledigte anzeigen`}
          </button>
          {showDone ? <ul className="-mx-1 space-y-0.5">{done.map(row)}</ul> : null}
        </>
      ) : null}
      {!disabled ? (
        <form
          className="flex items-center gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            const title = draft.trim();
            if (title.length < 2) return;
            add.mutate([{ title }], { onSuccess: () => setDraft("") });
          }}
        >
          <Plus className="size-3.5 shrink-0 text-ink-3" aria-hidden />
          <Input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Aufgabe hinzufügen …" aria-label="Aufgabe hinzufügen" maxLength={TITLE_MAX} className="h-7 border-transparent bg-transparent px-1 text-[13px] shadow-none focus:border-line-strong" />
        </form>
      ) : null}
      <Dialog open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
        {editing ? (
          <DialogContent title="Aufgabe bearbeiten">
            <TaskEditDialog task={editing} ticketNumber={ticket.number} onClose={() => setEditing(null)} />
          </DialogContent>
        ) : null}
      </Dialog>
      <Dialog open={suggestion !== null} onOpenChange={(o) => !o && setSuggestion(null)}>
        {suggestion ? (
          <DialogContent title="Aufgaben vorschlagen" description="Vorschlag der KI aus dem Verlauf, ähnlichen Tickets und Wissensartikeln. Haken Sie an, was übernommen werden soll – Texte lassen sich ändern." wide>
            <SuggestionDialog ticketNumber={ticket.number} data={suggestion} onClose={() => setSuggestion(null)} />
          </DialogContent>
        ) : null}
      </Dialog>
      </div>
    </SidebarSection>
  );
}
