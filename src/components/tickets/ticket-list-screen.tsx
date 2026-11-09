"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, BookmarkPlus, ListChecks, CalendarClock, ChevronLeft, ChevronRight, Inbox, Link2, PanelLeft, Pencil, Plus, RotateCcw, Rows2, Rows3, Search, Table2, Trash2, UserRound, UserRoundCheck, X, Zap } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import * as React from "react";
import { toast } from "sonner";
import { CategoryLabel, PriorityMark, SlaBadge, StatusBadge, TagChip } from "@/components/common/badges";
import { OrgLogo } from "@/components/common/org-logo";
import { Picker, type PickerOption } from "@/components/common/picker";
import { Button } from "@/components/ui/button";
import { CLOSE_TICKET_CONFIRM, useConfirm } from "@/components/ui/confirm";
import { Checkbox, Field, Input } from "@/components/ui/input";
import { Avatar, EmptyState, ErrorNote, Skeleton } from "@/components/ui/misc";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
  Dialog,
  DialogContent,
  DialogFooter,
  SheetContent,
} from "@/components/ui/overlays";
import type { BillingStatus, TicketChannel, TicketPriority, TicketStatus } from "@/generated/prisma/enums";
import { apiFetch } from "@/lib/client/api";
import { useHotkeys } from "@/lib/client/hotkeys";
import { useListDensity } from "@/lib/client/list-density";
import { qk, showError, useBulkUpdate, useCan, useMeta, useTickets, useViews, type MetaDto, type TicketListItemDto, type ViewDto } from "@/lib/client/queries";
import { useWorkspace } from "@/lib/client/store";
import { BELOW_LG_MEDIA_QUERY, useMediaQuery } from "@/lib/client/viewport";
import { useBulkTrash, useDeleteTicket, usePurgeTicket, useRestoreTicket, useTrashCount } from "@/lib/client/trash";
import { useBulkMacro, useMacros } from "@/lib/client/automation";
import { formatDate, formatDateTime, formatDue, formatRelative } from "@/lib/format";
import { BILLING_LABEL, CHANNEL_LABEL, PRIORITY_LABEL, PRIORITY_ORDER, STATUS_LABEL, STATUS_ORDER } from "@/lib/labels";
import type { ListDensity } from "@/lib/ticket-list-density";
import { cn } from "@/lib/utils";
import type { TicketFilter, TicketSortField } from "@/modules/tickets/schemas";

// ───────────────────────────── URL-Zustand ─────────────────────────────

/** `trash`: Ansicht „Papierkorb“ (gelöschte Tickets) statt einer gespeicherten Ansicht. */
type ListState = { viewId: string | null; trash: boolean; filter: TicketFilter; sort?: TicketSortField; dir?: "asc" | "desc"; page: number };

const LIST_KEYS = ["status", "priority", "assignee", "organizationId", "categoryId", "tags", "billingStatus", "channel"] as const;
/** Einzelwerte aus der Auswertung (Drill-down): Zeitraum der Anlage bzw. Lösung, nur wieder geöffnete Tickets. */
const RANGE_KEYS = ["createdFrom", "createdTo", "solvedFrom", "solvedTo"] as const;

function parseState(sp: URLSearchParams): ListState {
  const filter: TicketFilter = {};
  for (const key of LIST_KEYS) {
    const values = sp.get(key)?.split(",").filter(Boolean);
    if (values?.length) (filter as Record<string, string[]>)[key] = values;
  }
  const q = sp.get("q")?.trim();
  if (q) filter.q = q;
  for (const key of RANGE_KEYS) {
    const value = sp.get(key);
    if (value && !Number.isNaN(Date.parse(value))) filter[key] = value;
  }
  if (sp.get("reopened") === "1") filter.reopened = true;
  return {
    viewId: sp.get("view"),
    trash: sp.get("trash") === "1",
    filter,
    sort: (sp.get("sort") as TicketSortField | null) ?? undefined,
    dir: (sp.get("dir") as "asc" | "desc" | null) ?? undefined,
    page: Math.max(1, Number(sp.get("page")) || 1),
  };
}

function toSearch(state: ListState): string {
  const sp = new URLSearchParams();
  if (state.trash) sp.set("trash", "1");
  else if (state.viewId) sp.set("view", state.viewId);
  for (const key of LIST_KEYS) {
    const values = state.filter[key] as string[] | undefined;
    if (values?.length) sp.set(key, values.join(","));
  }
  if (state.filter.q) sp.set("q", state.filter.q);
  for (const key of RANGE_KEYS) if (state.filter[key]) sp.set(key, state.filter[key]!);
  if (state.filter.reopened) sp.set("reopened", "1");
  if (state.sort) sp.set("sort", state.sort);
  if (state.dir) sp.set("dir", state.dir);
  if (state.page > 1) sp.set("page", String(state.page));
  const qs = sp.toString();
  return qs ? `?${qs}` : "";
}

// ───────────────────────────── Ansichten ─────────────────────────────

function RenameViewForm({ view, onClose }: { view: ViewDto; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = React.useState(view.name);
  const save = useMutation({
    mutationFn: () => apiFetch(`/api/v1/views/${view.id}`, { method: "PATCH", body: { name } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.views });
      toast.success("Ansicht umbenannt");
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
      <Field label="Name">
        <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus required maxLength={80} />
      </Field>
      <ErrorNote error={save.error} />
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Abbrechen
        </Button>
        <Button type="submit" variant="primary" disabled={!name.trim() || save.isPending}>
          Umbenennen
        </Button>
      </DialogFooter>
    </form>
  );
}

function ViewsSidebar({
  views,
  activeId,
  trashActive,
  onSelect,
  onSelectTrash,
  onDeleted,
}: {
  views: ViewDto[] | undefined;
  activeId: string | null;
  trashActive: boolean;
  onSelect: (id: string) => void;
  onSelectTrash: () => void;
  onDeleted: (id: string) => void;
}) {
  const trashCount = useTrashCount();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [renaming, setRenaming] = React.useState<ViewDto | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/views/${id}`, { method: "DELETE" }),
    onSuccess: (_result, id) => {
      toast.success("Ansicht gelöscht");
      onDeleted(id);
      void qc.invalidateQueries({ queryKey: qk.views });
    },
    onError: showError,
  });
  const groups = [
    { title: "Ansichten", items: views?.filter((v) => v.shared) ?? [] },
    { title: "Meine Ansichten", items: views?.filter((v) => !v.shared) ?? [] },
  ];
  const actionButton = "flex size-5 items-center justify-center rounded text-ink-3 hover:bg-line";
  return (
    <nav aria-label="Ticketansichten" className="scroll-thin h-full overflow-y-auto px-2 py-3">
      {!views ? (
        <div className="space-y-2 px-1.5">
          {Array.from({ length: 7 }, (_, i) => (
            <Skeleton key={i} className="h-6" />
          ))}
        </div>
      ) : null}
      {groups.map((group) =>
        group.items.length ? (
          <div key={group.title} className="mb-4">
            <h2 className="px-2 pb-1 text-[12px] font-medium text-ink-3">{group.title}</h2>
            <ul>
              {group.items.map((view) => {
                const active = !trashActive && view.id === activeId;
                return (
                  <li key={view.id} className="group relative">
                    <button
                      type="button"
                      onClick={() => onSelect(view.id)}
                      aria-current={active ? "true" : undefined}
                      className={cn("flex h-7 w-full items-center justify-between gap-2 rounded-md px-2 text-left pointer-coarse:h-11 pointer-coarse:text-[14px]", active ? "bg-accent-soft font-medium text-accent" : "text-ink-2 hover:bg-surface-2 hover:text-ink")}
                    >
                      <span className="truncate">{view.name}</span>
                      <span className={cn("tnum text-[12px]", active ? "text-accent" : "text-ink-3", view.canEdit && "group-focus-within:opacity-0 group-hover:opacity-0")}>{view.count}</span>
                    </button>
                    {view.canEdit ? (
                      // Sichtbar bei Mauszeiger oder Tastaturfokus – nie per display:none aus der Tab-Reihenfolge genommen.
                      <span className="absolute top-1 right-1 flex gap-0.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
                        <button type="button" onClick={() => setRenaming(view)} aria-label={`Ansicht ${view.name} umbenennen`} className={cn(actionButton, "hover:text-ink")}>
                          <Pencil className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            if (await confirm({ title: `Ansicht „${view.name}“ löschen?`, description: "Die Tickets selbst bleiben unverändert.", confirmLabel: "Ansicht löschen", danger: true })) remove.mutate(view.id);
                          }}
                          aria-label={`Ansicht ${view.name} löschen`}
                          className={cn(actionButton, "hover:text-danger")}
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null,
      )}
      {views ? (
        <div className="border-t border-line pt-3">
          <button
            type="button"
            onClick={onSelectTrash}
            aria-current={trashActive ? "true" : undefined}
            className={cn("flex h-7 w-full items-center justify-between gap-2 rounded-md px-2 text-left pointer-coarse:h-11 pointer-coarse:text-[14px]", trashActive ? "bg-accent-soft font-medium text-accent" : "text-ink-2 hover:bg-surface-2 hover:text-ink")}
          >
            <span className="flex items-center gap-1.5 truncate">
              <Trash2 className="size-3.5 shrink-0" aria-hidden /> Papierkorb
            </span>
            <span className={cn("tnum text-[12px]", trashActive ? "text-accent" : "text-ink-3")}>{trashCount.data ?? ""}</span>
          </button>
        </div>
      ) : null}
      <Dialog open={renaming !== null} onOpenChange={(open) => !open && setRenaming(null)}>
        <DialogContent title="Ansicht umbenennen">{renaming ? <RenameViewForm view={renaming} onClose={() => setRenaming(null)} /> : null}</DialogContent>
      </Dialog>
    </nav>
  );
}

function SaveViewForm({ state, baseView, onClose, onSaved }: { state: ListState; baseView: ViewDto | undefined; onClose: () => void; onSaved: (id: string) => void }) {
  const qc = useQueryClient();
  const canShare = useCan("view.manageShared");
  const [name, setName] = React.useState("");
  const [shared, setShared] = React.useState(false);
  const save = useMutation({
    mutationFn: () =>
      apiFetch<{ id: string }>("/api/v1/views", {
        method: "POST",
        body: { name, shared, filter: { ...baseView?.filter, ...state.filter }, sortField: state.sort ?? baseView?.sortField ?? "updatedAt", sortDir: state.dir ?? baseView?.sortDir ?? "desc" },
      }),
    onSuccess: async (created) => {
      await qc.invalidateQueries({ queryKey: qk.views });
      toast.success("Ansicht gespeichert");
      onClose();
      onSaved(created.id);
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
      <Field label="Name">
        <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus required maxLength={80} placeholder="z. B. EDI-Tickets mit hoher Priorität" />
      </Field>
      {canShare ? (
        <label className="flex items-center gap-2">
          <Checkbox checked={shared} onChange={(e) => setShared(e.target.checked)} /> Für alle Benutzer sichtbar
        </label>
      ) : null}
      <ErrorNote error={save.error} />
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Abbrechen
        </Button>
        <Button type="submit" variant="primary" disabled={!name.trim() || save.isPending}>
          Ansicht speichern
        </Button>
      </DialogFooter>
    </form>
  );
}

function SaveViewDialog({ open, onOpenChange, state, baseView, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; state: ListState; baseView: ViewDto | undefined; onSaved: (id: string) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Ansicht speichern" description="Speichert die aktuellen Filter und die Sortierung als wiederverwendbare Ansicht.">
        <SaveViewForm state={state} baseView={baseView} onClose={() => onOpenChange(false)} onSaved={onSaved} />
      </DialogContent>
    </Dialog>
  );
}

// ───────────────────────────── Filterleiste ─────────────────────────────

function useFilterOptions(meta: MetaDto | undefined) {
  return React.useMemo(() => {
    const status: PickerOption[] = STATUS_ORDER.map((s) => ({ value: s, label: STATUS_LABEL[s] }));
    const priority: PickerOption[] = [...PRIORITY_ORDER].reverse().map((p) => ({ value: p, label: PRIORITY_LABEL[p] }));
    const assignee: PickerOption[] = [
      { value: "me", label: "Mir zugewiesen" },
      { value: "none", label: "Nicht zugewiesen" },
      ...(meta?.users.filter((u) => u.id !== meta.me.id).map((u) => ({ value: u.id, label: u.name, hint: u.email })) ?? []),
    ];
    const organization: PickerOption[] = meta?.organizations.map((o) => ({ value: o.id, label: o.name })) ?? [];
    const category: PickerOption[] = [{ value: "none", label: "Ohne Kategorie" }, ...(meta?.categories.map((c) => ({ value: c.id, label: c.name })) ?? [])];
    const tags: PickerOption[] = meta?.tags.map((t) => ({ value: t, label: t })) ?? [];
    const billing: PickerOption[] = (Object.keys(BILLING_LABEL) as BillingStatus[]).map((b) => ({ value: b, label: BILLING_LABEL[b] }));
    const channel: PickerOption[] = (Object.keys(CHANNEL_LABEL) as TicketChannel[]).map((c) => ({ value: c, label: CHANNEL_LABEL[c] }));
    return { status, priority, assignee, organization, category, tags, billing, channel };
  }, [meta]);
}

/** Zeitraum und „wieder geöffnet“ aus der Auswertung: als entfernbare Chips (nur, wenn gesetzt). */
function RangeChips({ filter, onClear }: { filter: TicketFilter; onClear: (patch: Partial<TicketFilter>) => void }) {
  const range = (from?: string, to?: string) => `${from ? formatDate(from) : "…"} – ${to ? formatDate(to) : "…"}`;
  const chips: { key: string; label: string; clear: Partial<TicketFilter> }[] = [];
  if (filter.createdFrom || filter.createdTo) chips.push({ key: "created", label: `Angelegt ${range(filter.createdFrom, filter.createdTo)}`, clear: { createdFrom: undefined, createdTo: undefined } });
  if (filter.solvedFrom || filter.solvedTo) chips.push({ key: "solved", label: `Gelöst ${range(filter.solvedFrom, filter.solvedTo)}`, clear: { solvedFrom: undefined, solvedTo: undefined } });
  if (filter.reopened) chips.push({ key: "reopened", label: "Wieder geöffnet", clear: { reopened: undefined } });
  return (
    <>
      {chips.map((c) => (
        <span key={c.key} data-filter-chip={c.key} className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-accent/40 bg-accent-soft pr-1 pl-2 text-[12px] text-accent max-md:rounded-full pointer-coarse:h-10">
          {c.label}
          <button type="button" onClick={() => onClear(c.clear)} aria-label={`Filter „${c.label}“ entfernen`} className="flex size-5 items-center justify-center rounded hover:bg-accent/10">
            <X className="size-3" />
          </button>
        </span>
      ))}
    </>
  );
}

function FilterPicker({ label, options, value, onChange }: { label: string; options: PickerOption[]; value: string[] | undefined; onChange: (v: string[]) => void }) {
  const count = value?.length ?? 0;
  return (
    <Picker
      multiple
      variant="inline"
      label={`Filter ${label}`}
      options={options}
      value={value ?? []}
      onChange={onChange}
      className={cn("border max-md:shrink-0 max-md:rounded-full max-md:px-3", count ? "border-accent/40 bg-accent-soft text-accent hover:bg-accent-soft" : "border-line text-ink-2")}
      renderValue={(selected) => (
        <span className={cn(count ? "text-accent" : "text-ink-2")}>
          {label}
          {count === 1 ? `: ${selected[0]?.label ?? ""}` : count > 1 ? ` (${count})` : ""}
        </span>
      )}
    />
  );
}

// ───────────────────────────── Tabelle ─────────────────────────────

const COLUMNS: { key: string; label: string; sort?: TicketSortField; className?: string }[] = [
  { key: "number", label: "Nr.", sort: "number", className: "w-16" },
  { key: "subject", label: "Betreff", sort: "subject" },
  { key: "organization", label: "Kunde", sort: "organization", className: "hidden w-48 md:table-cell" },
  { key: "assignee", label: "Bearbeiter", sort: "assignee", className: "hidden w-36 lg:table-cell" },
  { key: "status", label: "Status", sort: "status", className: "w-32" },
  { key: "priority", label: "Priorität", sort: "priority", className: "hidden w-24 sm:table-cell" },
  { key: "sla", label: "SLA", sort: "resolutionDueAt", className: "hidden w-36 xl:table-cell" },
  { key: "updatedAt", label: "Aktualisiert", sort: "updatedAt", className: "hidden w-28 sm:table-cell" },
];

/** Papierkorb: statt SLA und letzter Änderung der Termin der endgültigen Löschung und der Zeitpunkt des Löschens. */
const TRASH_COLUMNS: typeof COLUMNS = [
  ...COLUMNS.filter((c) => c.key !== "sla" && c.key !== "updatedAt"),
  { key: "purgeAt", label: "Endgültig am", className: "hidden w-28 xl:table-cell" },
  { key: "deletedAt", label: "Gelöscht", sort: "deletedAt", className: "hidden w-40 sm:table-cell" },
];

type RowProps = {
  ticket: TicketListItemDto;
  selected: boolean;
  focused: boolean;
  meId: string | undefined;
  onToggle: (shift: boolean) => void;
  onOpen: () => void;
  onQuick: (changes: { status?: TicketStatus; priority?: TicketPriority; assigneeId?: string | null }) => void;
  trash: boolean;
  /** Löschen (aus Listen), Wiederherstellen und Endgültig löschen (im Papierkorb); `null` = ohne Berechtigung. */
  onTrashAction: { delete: (() => void) | null; restore: (() => void) | null; purge: (() => void) | null };
};

/** Kontextmenü einer Listenzeile – gleich für Tabelle und zweizeilige Darstellung. */
function TicketRowMenu({ ticket, meId, onOpen, onQuick, trash, onTrashAction, children }: Omit<RowProps, "selected" | "focused" | "onToggle"> & { children: React.ReactElement }) {
  const confirm = useConfirm();
  const closed = ticket.status === "CLOSED";
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      {trash ? (
        <ContextMenuContent>
          <ContextMenuItem onSelect={onOpen}>Ticket öffnen</ContextMenuItem>
          {onTrashAction.restore || onTrashAction.purge ? <ContextMenuSeparator /> : null}
          {onTrashAction.restore ? (
            <ContextMenuItem onSelect={onTrashAction.restore}>
              <RotateCcw /> Wiederherstellen
            </ContextMenuItem>
          ) : null}
          {onTrashAction.purge ? (
            <ContextMenuItem onSelect={onTrashAction.purge} className="text-danger focus:text-danger">
              <Trash2 /> Endgültig löschen
            </ContextMenuItem>
          ) : null}
        </ContextMenuContent>
      ) : (
        <ContextMenuContent>
          <ContextMenuItem onSelect={onOpen}>Ticket öffnen</ContextMenuItem>
          <ContextMenuItem
            onSelect={() => {
              void navigator.clipboard.writeText(`${window.location.origin}/tickets/${ticket.number}`);
              toast.success("Link kopiert");
            }}
          >
            <Link2 /> Link kopieren
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem disabled={closed || !meId || ticket.assignee?.id === meId} onSelect={() => onQuick({ assigneeId: meId })}>
            <UserRoundCheck /> Mir zuweisen
          </ContextMenuItem>
          <ContextMenuSub>
            <ContextMenuSubTrigger disabled={closed}>Status ändern</ContextMenuSubTrigger>
            <ContextMenuSubContent>
              {STATUS_ORDER.filter((s) => s !== "NEW" && s !== ticket.status).map((s) => (
                <ContextMenuItem
                  key={s}
                  onSelect={async () => {
                    if (s !== "CLOSED" || (await confirm(CLOSE_TICKET_CONFIRM()))) onQuick({ status: s });
                  }}
                >
                  {STATUS_LABEL[s]}
                </ContextMenuItem>
              ))}
            </ContextMenuSubContent>
          </ContextMenuSub>
          <ContextMenuSub>
            <ContextMenuSubTrigger disabled={closed}>Priorität ändern</ContextMenuSubTrigger>
            <ContextMenuSubContent>
              {[...PRIORITY_ORDER].reverse().filter((p) => p !== ticket.priority).map((p) => (
                <ContextMenuItem key={p} onSelect={() => onQuick({ priority: p })}>
                  {PRIORITY_LABEL[p]}
                </ContextMenuItem>
              ))}
            </ContextMenuSubContent>
          </ContextMenuSub>
          {onTrashAction.delete ? (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem onSelect={onTrashAction.delete} className="text-danger focus:text-danger">
                <Trash2 /> Löschen
              </ContextMenuItem>
            </>
          ) : null}
        </ContextMenuContent>
      )}
    </ContextMenu>
  );
}

/** Scrollt die per Tastatur (j/k) fokussierte Zeile in den sichtbaren Bereich. */
function useScrollIntoViewWhen<T extends HTMLElement>(active: boolean) {
  const ref = React.useRef<T>(null);
  React.useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: "nearest" });
  }, [active]);
  return ref;
}

/** Beschriftungen in der Sortierauswahl der zweizeiligen Darstellung, wo sie von den Spaltenköpfen abweichen. */
const SORT_LABEL: Record<string, string> = { number: "Nummer", sla: "SLA-Frist", updatedAt: "Letzte Aktivität", deletedAt: "Gelöscht am" };

function TicketRow(props: RowProps) {
  const { ticket, selected, focused, onToggle, onOpen, trash } = props;
  const rowRef = useScrollIntoViewWhen<HTMLTableRowElement>(focused);
  const closed = ticket.status === "CLOSED";
  return (
    <TicketRowMenu {...props}>
      <tr
        ref={rowRef}
        onClick={onOpen}
        data-focused={focused || undefined}
        aria-selected={selected}
        className={cn("group h-10 cursor-pointer border-b border-line hover:bg-surface-2/70", selected && "bg-accent-soft/60 hover:bg-accent-soft/80", focused && "shadow-[inset_2px_0_0_var(--accent)]")}
      >
        <td className="w-9 pl-3" onClick={(e) => e.stopPropagation()}>
          <Checkbox checked={selected} onChange={() => undefined} onClick={(e) => onToggle(e.shiftKey)} aria-label={`Ticket ${ticket.number} auswählen`} />
        </td>
        <td className="tnum text-ink-3">{ticket.number}</td>
        <td className="max-w-0 pr-3">
          <div className="flex items-center gap-2">
            <Link href={`/tickets/${ticket.number}`} onClick={(e) => e.stopPropagation()} className={cn("truncate", ticket.status === "NEW" ? "font-semibold" : "font-medium", closed && "font-normal text-ink-2")}>
              {ticket.subject}
            </Link>
            {ticket.tags.slice(0, 2).map((tag) => (
              <span key={tag} className="hidden shrink-0 2xl:inline">
                <TagChip name={tag} />
              </span>
            ))}
          </div>
          <div className="truncate text-[12px] text-ink-3 md:hidden">{ticket.organization.name}</div>
        </td>
        <td className="hidden max-w-0 pr-3 text-ink-2 md:table-cell">
          <span className="flex min-w-0 items-center gap-1.5">
            <OrgLogo name={ticket.organization.name} logoUrl={ticket.organization.logoUrl} size={16} />
            <span className="truncate">{ticket.organization.name}</span>
          </span>
        </td>
        <td className="hidden max-w-0 pr-3 lg:table-cell">
          {ticket.assignee ? (
            <span className="flex items-center gap-1.5">
              <Avatar name={ticket.assignee.name} size={18} />
              <span className="truncate text-ink-2">{ticket.assignee.name}</span>
            </span>
          ) : (
            <span className="text-ink-3">Nicht zugewiesen</span>
          )}
        </td>
        <td>
          <StatusBadge status={ticket.status} />
        </td>
        <td className="hidden sm:table-cell">
          <PriorityMark priority={ticket.priority} />
        </td>
        {trash ? (
          <>
            <td className="hidden text-ink-3 xl:table-cell">{ticket.purgeAt ? formatDate(ticket.purgeAt) : "–"}</td>
            <td className="hidden max-w-0 pr-3 text-ink-3 sm:table-cell" title={ticket.deletedAt ? new Date(ticket.deletedAt).toLocaleString("de-DE") : undefined}>
              <span className="block truncate">
                {ticket.deletedAt ? formatRelative(ticket.deletedAt) : "–"}
                {ticket.deletedBy ? ` · ${ticket.deletedBy.name}` : ""}
              </span>
            </td>
          </>
        ) : (
          <>
            <td className="hidden xl:table-cell">
              <SlaBadge sla={ticket.sla} compact />
            </td>
            <td className="hidden pr-3 text-ink-3 sm:table-cell" title={new Date(ticket.updatedAt).toLocaleString("de-DE")}>
              {formatRelative(ticket.updatedAt)}
            </td>
          </>
        )}
      </tr>
    </TicketRowMenu>
  );
}

// ───────────────────────────── Zweizeilige Darstellung ─────────────────────────────

/** Frist rechts in der ersten Zeile: laufende SLA-Frist, sonst ein manuell gesetztes Fälligkeitsdatum offener Tickets. */
function DueIndicator({ ticket, fallback = null }: { ticket: TicketListItemDto; fallback?: React.ReactNode }) {
  const { sla } = ticket;
  if (sla.nextDueAt && sla.state !== "none" && sla.state !== "met") return <SlaBadge sla={sla} compact />;
  if (ticket.dueAt && ticket.status !== "SOLVED" && ticket.status !== "CLOSED") {
    const now = new Date();
    const overdue = new Date(ticket.dueAt).getTime() < now.getTime();
    return (
      <span className={cn("inline-flex h-5 items-center gap-1 rounded px-1.5 text-[11px] font-medium whitespace-nowrap", overdue ? "bg-danger-soft text-danger" : "text-ink-2")} title={`Fällig am ${formatDateTime(ticket.dueAt)}`}>
        <CalendarClock className="size-3" aria-hidden /> {formatDue(ticket.dueAt, now, true)}
      </span>
    );
  }
  return fallback;
}

function TicketTwoLineRow(props: RowProps) {
  const { ticket, selected, focused, onToggle, onOpen, trash } = props;
  const rowRef = useScrollIntoViewWhen<HTMLLIElement>(focused);
  const closed = ticket.status === "CLOSED";
  const extraTags = ticket.tags.length - 2;
  return (
    <TicketRowMenu {...props}>
      <li
        ref={rowRef}
        onClick={onOpen}
        data-focused={focused || undefined}
        data-selected={selected || undefined}
        data-ticket={ticket.number}
        className={cn(
          "group flex cursor-pointer gap-3 border-b border-line py-2 pr-3 pl-3 hover:bg-surface-2/70 max-sm:gap-2.5 max-sm:py-2.5",
          selected && "bg-accent-soft/60 hover:bg-accent-soft/80",
          focused && "shadow-[inset_2px_0_0_var(--accent)]",
        )}
      >
        {/* Mit Touch: Trefferfläche um das Kästchen herum (44 px), ohne das Ticket zu öffnen. */}
        <label className="flex items-center self-center pointer-coarse:-my-2 pointer-coarse:-ml-3 pointer-coarse:self-stretch pointer-coarse:px-3" onClick={(e) => e.stopPropagation()}>
          <Checkbox checked={selected} onChange={() => undefined} onClick={(e) => onToggle(e.shiftKey)} aria-label={`Ticket ${ticket.number} auswählen`} />
        </label>
        {/* Kundenlogo groß über beide Zeilen (ohne Logo: Initialen in derselben Größe); auf schmalen Bildschirmen etwas kleiner. */}
        <div className="flex shrink-0 items-center self-center" title={ticket.organization.name} data-testid="row-logo">
          <OrgLogo name={ticket.organization.name} logoUrl={ticket.organization.logoUrl} size={38} className="max-sm:hidden" />
          <OrgLogo name={ticket.organization.name} logoUrl={ticket.organization.logoUrl} size={32} className="sm:hidden" />
        </div>
        <div className="min-w-0 flex-1">
          {/* Zeile 1: Nummer, Betreff, Status, Priorität, Frist */}
          {/* Smartphone: Zeile 1 nur Betreff und Status – Nummer und Priorität stehen dort in Zeile 2. */}
          <div className="flex h-5 min-w-0 items-center gap-2">
            <span className="tnum shrink-0 text-[12px] text-ink-3 max-sm:hidden sm:w-12">#{ticket.number}</span>
            <Link
              href={`/tickets/${ticket.number}`}
              onClick={(e) => e.stopPropagation()}
              className={cn("min-w-0 truncate", closed ? "font-medium text-ink-2" : "font-semibold text-ink")}
            >
              {ticket.subject}
            </Link>
            <div className="ml-auto flex shrink-0 items-center gap-2 pl-2">
              {trash ? null : (
                <span className="hidden justify-end sm:flex sm:w-28">
                  <DueIndicator ticket={ticket} />
                </span>
              )}
              <span className="hidden w-[5.5rem] text-[12px] md:inline-flex">
                <PriorityMark priority={ticket.priority} />
              </span>
              <span className="max-sm:hidden md:hidden">
                <PriorityMark priority={ticket.priority} withLabel={false} />
              </span>
              <span className="flex justify-end sm:w-[7.25rem]">
                <StatusBadge status={ticket.status} />
              </span>
            </div>
          </div>
          {/* Zeile 2: Kunde, Ansprechpartner, Bearbeiter, Kategorie, Tags, letzte Aktivität */}
          <div className="mt-1 flex h-[18px] min-w-0 items-center gap-x-2.5 text-[12px] text-ink-3 sm:gap-x-3.5">
            <span className="flex min-w-0 shrink items-center gap-2.5 overflow-hidden sm:gap-3.5">
              <span className="flex shrink-0 items-center gap-1.5 sm:hidden">
                <PriorityMark priority={ticket.priority} withLabel={false} />
                <span className="tnum">#{ticket.number}</span>
              </span>
              <span className="flex max-w-60 min-w-0 shrink items-center text-ink-2" title="Kunde">
                <span className="truncate">{ticket.organization.name}</span>
              </span>
              {ticket.contact ? (
                <span className="hidden max-w-44 min-w-0 shrink items-center gap-1 sm:inline-flex" title="Ansprechpartner">
                  <UserRound className="size-3 shrink-0" aria-hidden />
                  <span className="truncate">{ticket.contact.name}</span>
                </span>
              ) : null}
              <span className="inline-flex max-w-40 shrink-0 items-center gap-1 sm:min-w-0 sm:shrink-[2]" title={ticket.assignee ? `Bearbeiter: ${ticket.assignee.name}` : "Nicht zugewiesen"}>
                {ticket.assignee ? (
                  <>
                    <Avatar name={ticket.assignee.name} size={14} />
                    <span className="truncate max-sm:sr-only">{ticket.assignee.name}</span>
                  </>
                ) : (
                  <span className="truncate italic max-sm:sr-only">Nicht zugewiesen</span>
                )}
              </span>
              {ticket.category ? (
                <span className="hidden min-w-0 shrink-0 lg:inline-flex" title="Kategorie">
                  <CategoryLabel category={ticket.category} />
                </span>
              ) : null}
              {ticket.tags.length ? (
                <span className="hidden shrink-0 items-center gap-1 xl:inline-flex">
                  {ticket.tags.slice(0, 2).map((tag) => (
                    <TagChip key={tag} name={tag} />
                  ))}
                  {extraTags > 0 ? <span title={ticket.tags.slice(2).join(", ")}>+{extraTags}</span> : null}
                </span>
              ) : null}
            </span>
            <span className="ml-auto flex shrink-0 items-center gap-3 pl-2">
              <TaskBadge tasks={ticket.tasks} />
              {ticket.unansweredCustomerMessage ? (
                <span className="inline-flex items-center gap-1 font-medium text-accent" title="Der Kunde hat nach der letzten Antwort geschrieben.">
                  <span className="size-1.5 rounded-full bg-accent" aria-hidden />
                  <span className="max-sm:sr-only">Neue Nachricht</span>
                </span>
              ) : null}
              {trash ? null : (
                <span className="sm:hidden">
                  <DueIndicator ticket={ticket} fallback={<span className="tnum">{formatRelative(ticket.updatedAt)}</span>} />
                </span>
              )}
              {trash ? (
                <>
                  <span className="hidden md:inline" title="Wird endgültig gelöscht am">
                    Endgültig am {ticket.purgeAt ? formatDate(ticket.purgeAt) : "–"}
                  </span>
                  <span className="tnum" title={ticket.deletedAt ? `Gelöscht am ${new Date(ticket.deletedAt).toLocaleString("de-DE")}` : undefined}>
                    Gelöscht {ticket.deletedAt ? formatRelative(ticket.deletedAt) : "–"}
                    {ticket.deletedBy ? <span className="max-sm:hidden"> · {ticket.deletedBy.name}</span> : null}
                  </span>
                </>
              ) : (
                <span className="tnum max-sm:hidden" title={`Zuletzt aktualisiert am ${new Date(ticket.updatedAt).toLocaleString("de-DE")}`}>
                  {formatRelative(ticket.updatedAt)}
                </span>
              )}
            </span>
          </div>
        </div>
      </li>
    </TicketRowMenu>
  );
}

/**
 * Dreizeilige Darstellung mit Bearbeitung in der Liste: Status, Priorität und Bearbeiter lassen sich direkt am Ticket
 * ändern, ohne es zu öffnen. Im Papierkorb und bei geschlossenen Tickets ist nichts editierbar. „Geschlossen“ bleibt
 * dem Ticket selbst vorbehalten (mit Rückfrage).
 */
function TicketThreeLineRow(props: RowProps) {
  const { ticket, selected, focused, onToggle, onOpen, onQuick, trash } = props;
  const rowRef = useScrollIntoViewWhen<HTMLLIElement>(focused);
  const meta = useMeta();
  const closed = ticket.status === "CLOSED";
  const editable = !trash && !closed;
  const statusOptions = STATUS_ORDER.filter((s) => s !== "CLOSED" && (s !== "NEW" || ticket.status === "NEW")).map((s) => ({ value: s, label: STATUS_LABEL[s] }));
  const priorityOptions = [...PRIORITY_ORDER].reverse().map((p) => ({ value: p, label: PRIORITY_LABEL[p], icon: <PriorityMark priority={p} withLabel={false} /> }));
  const users = (meta.data?.users ?? []).map((u) => ({ value: u.id, label: u.id === meta.data?.me.id ? `${u.name} (ich)` : u.name, hint: u.email }));
  return (
    <TicketRowMenu {...props}>
      <li
        ref={rowRef}
        onClick={onOpen}
        data-focused={focused || undefined}
        data-selected={selected || undefined}
        data-ticket={ticket.number}
        data-testid="ticket-three-line"
        className={cn(
          "group flex cursor-pointer gap-3 border-b border-line py-2.5 pr-3 pl-3 hover:bg-surface-2/70 max-sm:gap-2.5",
          selected && "bg-accent-soft/60 hover:bg-accent-soft/80",
          focused && "shadow-[inset_2px_0_0_var(--accent)]",
        )}
      >
        <label className="flex items-center self-center pointer-coarse:-my-2 pointer-coarse:-ml-3 pointer-coarse:self-stretch pointer-coarse:px-3" onClick={(e) => e.stopPropagation()}>
          <Checkbox checked={selected} onChange={() => undefined} onClick={(e) => onToggle(e.shiftKey)} aria-label={`Ticket ${ticket.number} auswählen`} />
        </label>
        <div className="flex shrink-0 items-center self-center" title={ticket.organization.name}>
          <OrgLogo name={ticket.organization.name} logoUrl={ticket.organization.logoUrl} size={38} className="max-sm:hidden" />
          <OrgLogo name={ticket.organization.name} logoUrl={ticket.organization.logoUrl} size={32} className="sm:hidden" />
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          {/* Zeile 1: Nummer, Betreff, Frist, letzte Aktivität */}
          <div className="flex h-5 min-w-0 items-center gap-2">
            <span className="tnum shrink-0 text-[12px] text-ink-3 max-sm:hidden sm:w-12">#{ticket.number}</span>
            <Link href={`/tickets/${ticket.number}`} onClick={(e) => e.stopPropagation()} className={cn("min-w-0 truncate", closed ? "font-medium text-ink-2" : "font-semibold text-ink")}>
              {ticket.subject}
            </Link>
            {ticket.unansweredCustomerMessage ? (
              <span className="inline-flex shrink-0 items-center gap-1 text-[12px] font-medium text-accent" title="Der Kunde hat nach der letzten Antwort geschrieben.">
                <span className="size-1.5 rounded-full bg-accent" aria-hidden />
                <span className="max-sm:sr-only">Neue Nachricht</span>
              </span>
            ) : null}
            <div className="ml-auto flex shrink-0 items-center gap-2 pl-2">
              <TaskBadge tasks={ticket.tasks} />
              {trash ? null : <DueIndicator ticket={ticket} />}
              <span className="tnum text-[12px] text-ink-3 max-sm:hidden" title={`Zuletzt aktualisiert am ${new Date(ticket.updatedAt).toLocaleString("de-DE")}`}>
                {formatRelative(ticket.updatedAt)}
              </span>
            </div>
          </div>
          {/* Zeile 2: Kunde, Ansprechpartner, Kategorie, Tags */}
          <div className="flex h-[18px] min-w-0 items-center gap-x-3.5 text-[12px] text-ink-3">
            <span className="flex max-w-60 min-w-0 shrink items-center text-ink-2" title="Kunde">
              <span className="truncate">{ticket.organization.name}</span>
            </span>
            {ticket.contact ? (
              <span className="hidden max-w-44 min-w-0 shrink items-center gap-1 sm:inline-flex" title="Ansprechpartner">
                <UserRound className="size-3 shrink-0" aria-hidden />
                <span className="truncate">{ticket.contact.name}</span>
              </span>
            ) : null}
            {ticket.category ? (
              <span className="hidden min-w-0 shrink-0 md:inline-flex" title="Kategorie">
                <CategoryLabel category={ticket.category} />
              </span>
            ) : null}
            {ticket.tags.length ? (
              <span className="hidden shrink-0 items-center gap-1 lg:inline-flex">
                {ticket.tags.slice(0, 3).map((tag) => (
                  <TagChip key={tag} name={tag} />
                ))}
                {ticket.tags.length > 3 ? <span title={ticket.tags.slice(3).join(", ")}>+{ticket.tags.length - 3}</span> : null}
              </span>
            ) : null}
          </div>
          {/* Zeile 3: Status, Priorität, Bearbeiter – direkt änderbar */}
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1" onClick={(e) => e.stopPropagation()} data-testid="ticket-inline-edit">
            <Picker
              variant="inline"
              label="Status"
              disabled={!editable}
              options={statusOptions}
              value={ticket.status}
              onChange={(v) => v && v !== ticket.status && onQuick({ status: v as TicketStatus })}
              renderValue={() => <StatusBadge status={ticket.status} />}
            />
            <Picker
              variant="inline"
              label="Priorität"
              disabled={!editable}
              options={priorityOptions}
              value={ticket.priority}
              onChange={(v) => v && v !== ticket.priority && onQuick({ priority: v as TicketPriority })}
              renderValue={() => <PriorityMark priority={ticket.priority} />}
            />
            <Picker
              variant="inline"
              label="Bearbeiter"
              disabled={!editable}
              clearable
              placeholder="Nicht zugewiesen"
              options={users}
              value={ticket.assignee?.id ?? null}
              onChange={(v) => onQuick({ assigneeId: v })}
              className="max-w-48"
              renderValue={() =>
                ticket.assignee ? (
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Avatar name={ticket.assignee.name} size={16} />
                    <span className="truncate">{ticket.assignee.name}</span>
                  </span>
                ) : (
                  <span className="text-ink-3">Nicht zugewiesen</span>
                )
              }
            />
          </div>
        </div>
      </li>
    </TicketRowMenu>
  );
}

/** Umschalter „Tabelle | Zweizeilig“ (Radiogruppe: Pfeiltasten wechseln, Tab verlässt die Gruppe). */
function DensitySwitch({ value, onChange }: { value: ListDensity; onChange: (density: ListDensity) => void }) {
  const refs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const options = [
    { value: "table" as const, label: "Tabelle", icon: Table2 },
    { value: "twoLine" as const, label: "Zweizeilig", icon: Rows2 },
    { value: "threeLine" as const, label: "Dreizeilig", icon: Rows3 },
  ];
  const onKeyDown = (e: React.KeyboardEvent, index: number) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    const target = e.key === "Home" ? 0 : e.key === "End" ? options.length - 1 : step ? (index + step + options.length) % options.length : -1;
    if (target < 0) return;
    e.preventDefault();
    onChange(options[target]!.value);
    refs.current[target]?.focus();
  };
  return (
    <div role="radiogroup" aria-label="Darstellung der Ticketliste" className="inline-flex h-7 shrink-0 items-center rounded-md border border-line bg-surface-2 p-0.5 pointer-coarse:h-10">
      {options.map((o, i) => {
        const checked = value === o.value;
        return (
          <button
            key={o.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            title={o.label}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={cn(
              "inline-flex h-full items-center gap-1.5 rounded-[5px] px-2 text-[12px] font-medium pointer-coarse:px-3 transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent",
              checked ? "bg-surface text-ink shadow-[0_1px_2px_rgb(16_24_40/12%)] ring-1 ring-line" : "text-ink-3 hover:text-ink",
            )}
          >
            <o.icon className="size-3.5" aria-hidden />
            <span className="max-md:sr-only">{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}

// ───────────────────────────── Massenaktionen ─────────────────────────────

/** Papierkorb: Massenaktionen Wiederherstellen und (Administratoren) Endgültig löschen. */
function TrashBulkBar({ ids, onDone }: { ids: string[]; onDone: () => void }) {
  const confirm = useConfirm();
  const canRestore = useCan("ticket.delete");
  const canPurge = useCan("ticket.purge");
  const restore = useBulkTrash("restore");
  const purge = useBulkTrash("purge");
  const count = ids.length === 1 ? "1 Ticket" : `${ids.length} Tickets`;
  return (
    <div role="toolbar" aria-label="Massenaktionen" className="flex flex-wrap items-center gap-2 border-b border-accent/30 bg-accent-soft px-3 py-1.5">
      <span className="font-medium text-accent">{count} ausgewählt</span>
      {canRestore ? (
        <Button size="sm" disabled={restore.isPending} onClick={() => restore.mutate(ids, { onSuccess: onDone })}>
          <RotateCcw /> Wiederherstellen
        </Button>
      ) : null}
      {canPurge ? (
        <Button
          size="sm"
          variant="danger"
          disabled={purge.isPending}
          onClick={async () => {
            const ok = await confirm({
              title: `${count} endgültig löschen?`,
              description: "Nachrichten, Anhänge und Verknüpfungen werden sofort und unwiderruflich gelöscht. Das Audit-Log bleibt erhalten.",
              confirmLabel: "Endgültig löschen",
              danger: true,
            });
            if (ok) purge.mutate(ids, { onSuccess: onDone });
          }}
        >
          <Trash2 /> Endgültig löschen
        </Button>
      ) : null}
      <Button variant="ghost" size="sm" onClick={onDone} className="ml-auto">
        <X /> Auswahl aufheben
      </Button>
    </div>
  );
}

function BulkBar({ ids, meta, onDone }: { ids: string[]; meta: MetaDto | undefined; onDone: () => void }) {
  const bulk = useBulkUpdate();
  const macros = useMacros();
  const bulkMacro = useBulkMacro();
  const confirm = useConfirm();
  const canDelete = useCan("ticket.delete");
  const remove = useBulkTrash("delete");
  const apply = (changes: Parameters<typeof bulk.mutate>[0]["changes"]) => bulk.mutate({ ticketIds: ids, changes }, { onSuccess: onDone });
  const [tag, setTag] = React.useState("");
  return (
    <div role="toolbar" aria-label="Massenaktionen" className="flex flex-wrap items-center gap-2 border-b border-accent/30 bg-accent-soft px-3 py-1.5">
      <span className="font-medium text-accent">
        {ids.length} {ids.length === 1 ? "Ticket" : "Tickets"} ausgewählt
      </span>
      <Picker
        variant="inline"
        label="Bearbeiter für Auswahl setzen"
        className="border border-accent/30 bg-surface"
        options={[{ value: "__none__", label: "Zuweisung entfernen" }, ...(meta?.users.map((u) => ({ value: u.id, label: u.name })) ?? [])]}
        value={null}
        onChange={(v) => v && apply({ assigneeId: v === "__none__" ? null : v })}
        renderValue={() => <span className="text-ink">Zuweisen</span>}
      />
      <Picker
        variant="inline"
        label="Status für Auswahl setzen"
        className="border border-accent/30 bg-surface"
        options={STATUS_ORDER.filter((s) => s !== "NEW").map((s) => ({ value: s, label: STATUS_LABEL[s] }))}
        value={null}
        onChange={async (v) => {
          if (v && (v !== "CLOSED" || (await confirm(CLOSE_TICKET_CONFIRM(ids.length))))) apply({ status: v as TicketStatus });
        }}
        renderValue={() => <span className="text-ink">Status</span>}
      />
      <Picker
        variant="inline"
        label="Priorität für Auswahl setzen"
        className="border border-accent/30 bg-surface"
        options={[...PRIORITY_ORDER].reverse().map((p) => ({ value: p, label: PRIORITY_LABEL[p] }))}
        value={null}
        onChange={(v) => v && apply({ priority: v as TicketPriority })}
        renderValue={() => <span className="text-ink">Priorität</span>}
      />
      <Picker
        variant="inline"
        label="Kategorie für Auswahl setzen"
        className="border border-accent/30 bg-surface"
        options={[{ value: "__none__", label: "Kategorie entfernen" }, ...(meta?.categories.map((c) => ({ value: c.id, label: c.name })) ?? [])]}
        value={null}
        onChange={(v) => v && apply({ categoryId: v === "__none__" ? null : v })}
        renderValue={() => <span className="text-ink">Kategorie</span>}
      />
      {macros.data?.length ? (
        <Picker
          variant="inline"
          label="Makro auf Auswahl anwenden"
          className="border border-accent/30 bg-surface"
          options={macros.data.filter((m) => m.actions).map((m) => ({ value: m.id, label: m.name, hint: m.actions?.text ? "Text nur im einzelnen Ticket" : undefined }))}
          value={null}
          onChange={(v) => v && bulkMacro.mutate({ macroId: v, ticketIds: ids }, { onSuccess: onDone })}
          renderValue={() => (
            <span className="flex items-center gap-1 text-ink">
              <Zap className="size-3.5" /> Makro
            </span>
          )}
        />
      ) : null}
      <form
        className="flex items-center gap-1"
        onSubmit={(e) => {
          e.preventDefault();
          // Wie im Ticket: Leerzeichen werden zu Bindestrichen.
          const name = tag.trim().toLowerCase().replace(/\s+/g, "-");
          if (name) apply({ addTags: [name] });
          setTag("");
        }}
      >
        <Input value={tag} onChange={(e) => setTag(e.target.value)} placeholder="Tag hinzufügen" aria-label="Tag für Auswahl hinzufügen" className="h-7 w-32 text-[12px]" />
      </form>
      {canDelete ? (
        <Button
          size="sm"
          variant="danger"
          disabled={remove.isPending}
          onClick={async () => {
            const count = ids.length === 1 ? "1 Ticket" : `${ids.length} Tickets`;
            const ok = await confirm({
              title: `${count} löschen?`,
              description: `${ids.length === 1 ? "Das Ticket kommt" : "Die Tickets kommen"} in den Papierkorb und ${ids.length === 1 ? "wird" : "werden"} nach ${meta?.trashRetentionDays ?? 30} Tagen endgültig gelöscht. Bis dahin lässt sich alles wiederherstellen. Tickets mit Zeitbuchungen oder Timern bleiben bestehen.`,
              confirmLabel: "In den Papierkorb",
              danger: true,
            });
            if (ok) remove.mutate(ids, { onSuccess: onDone });
          }}
        >
          <Trash2 /> Löschen
        </Button>
      ) : null}
      <Button variant="ghost" size="sm" onClick={onDone} className="ml-auto">
        <X /> Auswahl aufheben
      </Button>
    </div>
  );
}

// ───────────────────────────── Bildschirm ─────────────────────────────

const NO_SELECTION: Set<string> = new Set();

export function TicketListScreen() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const qc = useQueryClient();
  const meta = useMeta();
  const views = useViews();
  const setLastListUrl = useWorkspace((s) => s.setLastListUrl);
  const startQueue = useWorkspace((s) => s.startQueue);

  const state = React.useMemo(() => parseState(new URLSearchParams(searchParams.toString())), [searchParams]);
  const defaultViewId = views.data?.find((v) => v.systemKey === "my_unsolved")?.id ?? views.data?.[0]?.id ?? null;
  // Unbekannte Ansicht in der URL (gelöscht oder nicht mehr freigegeben): auf die Standardansicht zurückfallen.
  const viewId = state.viewId && (!views.data || views.data.some((v) => v.id === state.viewId)) ? state.viewId : defaultViewId;
  const trash = state.trash;
  const activeView = trash ? undefined : views.data?.find((v) => v.id === viewId);
  const sort = state.sort ?? activeView?.sortField ?? (trash ? "deletedAt" : "updatedAt");
  const dir = state.dir ?? activeView?.sortDir ?? "desc";
  const canDelete = useCan("ticket.delete");
  const canPurge = useCan("ticket.purge");
  const confirm = useConfirm();
  const deleteOne = useDeleteTicket();
  const restoreOne = useRestoreTicket();
  const purgeOne = usePurgeTicket();
  const [density, setDensity] = useListDensity(meta.data?.me.id);
  const RowComponent = density === "threeLine" ? TicketThreeLineRow : TicketTwoLineRow;

  const [searchText, setSearchText] = React.useState(state.filter.q ?? "");
  const setState = React.useCallback(
    (next: Partial<ListState>, resetPage = true) => {
      const merged: ListState = { ...state, ...next, page: next.page ?? (resetPage ? 1 : state.page) };
      router.replace(`${pathname}${toSearch(merged)}`, { scroll: false });
    },
    [state, router, pathname],
  );
  const setFilter = (patch: Partial<TicketFilter>) => setState({ filter: { ...state.filter, ...patch } });
  const resetFilters = () => {
    clearSearch();
    setState({ filter: {}, sort: undefined, dir: undefined });
  };

  React.useEffect(() => {
    setLastListUrl(`${pathname}${toSearch(state)}`);
  }, [state, pathname, setLastListUrl]);

  // Papierkorb: keine gespeicherte Ansicht, nur gelöschte Tickets – standardmäßig zuletzt gelöschte zuerst.
  const tickets = useTickets(
    trash
      ? { filter: { ...state.filter, trash: true }, sort: state.sort ?? "deletedAt", dir: state.dir ?? "desc", page: state.page }
      : { viewId: viewId ?? undefined, filter: state.filter, sort: state.sort, dir: state.dir, page: state.page },
    views.isSuccess,
  );
  const items = tickets.data?.items ?? [];
  const options = useFilterOptions(meta.data);

  // Suchfeld: Die Eingabe wird mit Verzögerung in den Filter übernommen. Der Timer liest dabei den Zustand
  // zum Zeitpunkt seines Ablaufs (nicht den beim Tippen) – ein zwischenzeitlicher Ansichtswechsel oder
  // „Zurücksetzen“ wird sonst von der verspäteten Suche wieder rückgängig gemacht.
  const latest = React.useRef({ state, pathname });
  React.useEffect(() => {
    latest.current = { state, pathname };
  });
  const searchTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onSearchChange = (text: string) => {
    setSearchText(text);
    clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => {
      const current = latest.current;
      const q = text.trim() || undefined;
      if (q === current.state.filter.q) return;
      router.replace(`${current.pathname}${toSearch({ ...current.state, filter: { ...current.state.filter, q }, page: 1 })}`, { scroll: false });
    }, 300);
  };
  const clearSearch = () => {
    clearTimeout(searchTimer.current);
    setSearchText("");
  };
  React.useEffect(() => () => clearTimeout(searchTimer.current), []);

  // Auswahl und Tastaturfokus gelten nur für die aktuelle Liste (Ansicht, Filter, Seite) –
  // wechselt diese, sind beide automatisch leer.
  const scope = `${trash ? "trash" : (viewId ?? "")}|${searchParams.toString()}`;
  const [selection, setSelection] = React.useState<{ scope: string; ids: Set<string> }>({ scope, ids: NO_SELECTION });
  const [focus, setFocus] = React.useState({ scope, index: -1 });
  const selected = selection.scope === scope ? selection.ids : NO_SELECTION;
  const focusIndex = focus.scope === scope ? focus.index : -1;
  const setSelected = (update: Set<string> | ((prev: Set<string>) => Set<string>)) =>
    setSelection((prev) => ({ scope, ids: typeof update === "function" ? update(prev.scope === scope ? prev.ids : NO_SELECTION) : update }));
  const setFocusIndex = (update: (prev: number) => number) => setFocus((prev) => ({ scope, index: update(prev.scope === scope ? prev.index : -1) }));
  const lastToggled = React.useRef<number | null>(null);

  const toggle = (index: number, shift: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      const id = items[index]!.id;
      if (shift && lastToggled.current !== null) {
        const [a, b] = [Math.min(lastToggled.current, index), Math.max(lastToggled.current, index)];
        for (let i = a; i <= b; i++) next.add(items[i]!.id);
      } else if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    lastToggled.current = index;
  };

  const open = (ticket: TicketListItemDto) => router.push(`/tickets/${ticket.number}`);
  const quick = useMutation({
    mutationFn: ({ id, changes }: { id: string; changes: object }) => apiFetch(`/api/v1/tickets/${id}`, { method: "PATCH", body: changes }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["tickets"] });
      void qc.invalidateQueries({ queryKey: qk.views });
      void qc.invalidateQueries({ queryKey: ["ticket"] });
    },
    onError: showError,
  });

  useHotkeys({
    j: () => setFocusIndex((i) => Math.min(items.length - 1, i + 1)),
    k: () => setFocusIndex((i) => Math.max(0, i - 1)),
    Enter: () => focusIndex >= 0 && items[focusIndex] && open(items[focusIndex]),
    o: () => focusIndex >= 0 && items[focusIndex] && open(items[focusIndex]),
    x: () => focusIndex >= 0 && items[focusIndex] && toggle(focusIndex, false),
    Escape: () => setSelected(new Set()),
  });

  const [saveOpen, setSaveOpen] = React.useState(false);
  const [sidebarOpen, setSidebarOpen] = React.useState(false);
  const narrowViews = useMediaQuery(BELOW_LG_MEDIA_QUERY);
  const hasAdHocFilter = Object.keys(state.filter).length > 0;
  const allSelected = items.length > 0 && items.every((t) => selected.has(t.id));
  const total = tickets.data?.total ?? 0;
  const pageSize = tickets.data?.pageSize ?? 50;
  const from = total === 0 ? 0 : (state.page - 1) * pageSize + 1;
  const to = Math.min(total, state.page * pageSize);

  const columns = trash ? TRASH_COLUMNS : COLUMNS;
  const trashActions = (ticket: TicketListItemDto) => ({
    delete: canDelete
      ? async () => {
          const ok = await confirm({
            title: `Ticket #${ticket.number} löschen?`,
            description: `Das Ticket kommt in den Papierkorb und wird nach ${meta.data?.trashRetentionDays ?? 30} Tagen endgültig gelöscht. Bis dahin lässt es sich wiederherstellen.`,
            confirmLabel: "In den Papierkorb",
            danger: true,
          });
          if (ok) deleteOne.mutate(ticket.id, { onSuccess: () => toast.success(`Ticket #${ticket.number} in den Papierkorb verschoben`, { action: { label: "Rückgängig", onClick: () => restoreOne.mutate(ticket.id) } }) });
        }
      : null,
    restore: canDelete ? () => restoreOne.mutate(ticket.id) : null,
    purge: canPurge
      ? async () => {
          const ok = await confirm({ title: `Ticket #${ticket.number} endgültig löschen?`, description: "Nachrichten, Anhänge und Verknüpfungen werden sofort und unwiderruflich gelöscht. Das Audit-Log bleibt erhalten.", confirmLabel: "Endgültig löschen", danger: true });
          if (ok) purgeOne.mutate(ticket.id);
        }
      : null,
  });

  const sortOptions: PickerOption[] = columns.filter((c) => c.sort).map((c) => ({ value: c.sort!, label: SORT_LABEL[c.key] ?? c.label }));
  const toggleSort = (field: TicketSortField) => {
    if (sort === field) setState({ sort: field, dir: dir === "asc" ? "desc" : "asc" });
    else setState({ sort: field, dir: field === "updatedAt" || field === "createdAt" || field === "priority" ? "desc" : "asc" });
  };

  return (
    <div className="flex h-full">
      {/* Ansichten: ab 1024 px als Spalte, darunter als Blatt von links. */}
      {narrowViews ? (
        <Dialog open={sidebarOpen} onOpenChange={setSidebarOpen}>
          <SheetContent title="Ansichten" side="left">
            <ViewsSidebar
          views={views.data}
          activeId={viewId}
          trashActive={trash}
          onSelect={(id) => {
            setSidebarOpen(false);
            clearSearch();
            router.replace(`${pathname}?view=${id}`, { scroll: false });
          }}
          onSelectTrash={() => {
            setSidebarOpen(false);
            clearSearch();
            router.replace(`${pathname}?trash=1`, { scroll: false });
          }}
          onDeleted={(id) => {
            // Die gerade angezeigte Ansicht wurde gelöscht: zur Standardansicht wechseln.
            if (id === viewId) {
              clearSearch();
              router.replace(pathname, { scroll: false });
            }
          }}
        />
          </SheetContent>
        </Dialog>
      ) : (
        <aside className="w-56 shrink-0 border-r border-line bg-surface">
          <ViewsSidebar
          views={views.data}
          activeId={viewId}
          trashActive={trash}
          onSelect={(id) => {
            setSidebarOpen(false);
            clearSearch();
            router.replace(`${pathname}?view=${id}`, { scroll: false });
          }}
          onSelectTrash={() => {
            setSidebarOpen(false);
            clearSearch();
            router.replace(`${pathname}?trash=1`, { scroll: false });
          }}
          onDeleted={(id) => {
            // Die gerade angezeigte Ansicht wurde gelöscht: zur Standardansicht wechseln.
            if (id === viewId) {
              clearSearch();
              router.replace(pathname, { scroll: false });
            }
          }}
        />
        </aside>
      )}

      <section className="flex min-w-0 flex-1 flex-col" aria-label="Ticketliste">
        {/* Kopf */}
        <div className="flex items-center gap-2 border-b border-line bg-surface px-3 py-2">
          <Button variant="ghost" size="icon-sm" className="lg:hidden" onClick={() => setSidebarOpen((o) => !o)} aria-label="Ansichten ein- oder ausblenden" aria-expanded={sidebarOpen}>
            <PanelLeft />
          </Button>
          <h1 className="truncate text-[15px] font-semibold">{trash ? "Papierkorb" : (activeView?.name ?? "Tickets")}</h1>
          <span className="tnum text-ink-3">{tickets.data ? total : ""}</span>
          {trash ? <span className="hidden truncate text-[12px] text-ink-3 md:inline">Gelöschte Tickets werden nach {meta.data?.trashRetentionDays ?? 30} Tagen endgültig gelöscht.</span> : null}
          <div className="ml-auto flex items-center gap-2">
            <DensitySwitch value={density} onChange={setDensity} />
            {!trash && items.length > 0 ? (
              <Button
                size="sm"
                onClick={() => {
                  startQueue({ label: activeView?.name ?? "Tickets", listUrl: `${pathname}${searchParams.toString() ? `?${searchParams.toString()}` : ""}`, numbers: items.map((t) => t.number) });
                  router.push(`/tickets/${items[0]!.number}`);
                }}
                title="Tickets dieser Liste nacheinander bearbeiten – nach dem Senden geht es automatisch zum nächsten (Tasten J und K)"
              >
                <ListChecks /> <span className="max-sm:sr-only">Abarbeiten</span>
              </Button>
            ) : null}
            <Button variant="primary" size="sm" onClick={() => router.push("/tickets/new")}>
              <Plus /> <span className="max-sm:sr-only">Neues Ticket</span>
            </Button>
          </div>
        </div>

        {/* Filter – auf dem Smartphone: Suche in voller Breite, darunter die Filter als waagerecht scrollende Leiste. */}
        <div className="flex flex-wrap items-center gap-1.5 border-b border-line bg-surface px-3 py-1.5 max-md:py-2">
          <div className="relative max-md:basis-full">
            <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-ink-3 pointer-coarse:left-3 pointer-coarse:size-4" />
            <Input value={searchText} onChange={(e) => onSearchChange(e.target.value)} placeholder="In dieser Ansicht suchen" aria-label="In dieser Ansicht suchen" className="h-7 w-56 pl-7 text-[12px] max-md:w-full pointer-coarse:pl-9" enterKeyHint="search" />
          </div>
          <div className="contents max-md:-mx-3 max-md:flex max-md:min-w-0 max-md:flex-[1_0_calc(100%+1.5rem)] max-md:scroll-x-touch max-md:gap-1.5 max-md:px-3">
          <FilterPicker label="Status" options={options.status} value={state.filter.status} onChange={(v) => setFilter({ status: v.length ? (v as TicketStatus[]) : undefined })} />
          <FilterPicker label="Priorität" options={options.priority} value={state.filter.priority} onChange={(v) => setFilter({ priority: v.length ? (v as TicketPriority[]) : undefined })} />
          <FilterPicker label="Bearbeiter" options={options.assignee} value={state.filter.assignee} onChange={(v) => setFilter({ assignee: v.length ? v : undefined })} />
          <FilterPicker label="Kunde" options={options.organization} value={state.filter.organizationId} onChange={(v) => setFilter({ organizationId: v.length ? v : undefined })} />
          <FilterPicker label="Kategorie" options={options.category} value={state.filter.categoryId} onChange={(v) => setFilter({ categoryId: v.length ? v : undefined })} />
          {/* Immer rendern (auch ohne Tags): gleiche Struktur bei Server- und Client-Rendering. */}
          <FilterPicker label="Tags" options={options.tags} value={state.filter.tags} onChange={(v) => setFilter({ tags: v.length ? v : undefined })} />
          <FilterPicker label="Abrechnung" options={options.billing} value={state.filter.billingStatus} onChange={(v) => setFilter({ billingStatus: v.length ? (v as BillingStatus[]) : undefined })} />
          {state.filter.channel?.length ? <FilterPicker label="Kanal" options={options.channel} value={state.filter.channel} onChange={(v) => setFilter({ channel: v.length ? (v as TicketChannel[]) : undefined })} /> : null}
          <RangeChips filter={state.filter} onClear={(patch) => setFilter(patch)} />
          {hasAdHocFilter || state.sort ? (
            <>
              <Button variant="ghost" size="sm" onClick={resetFilters}>
                Zurücksetzen
              </Button>
              {trash ? null : (
                <Button variant="ghost" size="sm" onClick={() => setSaveOpen(true)}>
                  <BookmarkPlus /> Als Ansicht speichern
                </Button>
              )}
            </>
          ) : null}
          </div>
        </div>

        {selected.size > 0 ? (
          trash ? <TrashBulkBar ids={[...selected]} onDone={() => setSelected(new Set())} /> : <BulkBar ids={[...selected]} meta={meta.data} onDone={() => setSelected(new Set())} />
        ) : null}

        {/* Tabelle */}
        <div className="scroll-thin min-h-0 flex-1 overflow-auto bg-surface">
          <ErrorNote error={tickets.error ?? views.error} className="m-3" />
          {density !== "table" ? (
            <>
              <div className="sticky top-0 z-10 flex h-8 items-center gap-3 bg-surface pr-2 pl-3 text-[12px] text-ink-3 shadow-[inset_0_-1px_0_var(--line)]">
                <Checkbox checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(items.map((t) => t.id)))} aria-label="Alle Tickets dieser Seite auswählen" disabled={items.length === 0} />
                <span className={cn("truncate", selected.size === 0 && "max-sm:hidden")} aria-hidden>
                  {selected.size > 0 ? `${selected.size} von ${items.length} ausgewählt` : "Alle auswählen"}
                </span>
                <div className="ml-auto flex items-center gap-0.5">
                  <Picker
                    variant="inline"
                    label="Sortieren nach"
                    options={sortOptions}
                    value={sort}
                    onChange={(v) => v && v !== sort && toggleSort(v as TicketSortField)}
                    align="end"
                    className="text-[12px]"
                    renderValue={(sel) => (
                      <span className="text-ink-3">
                        Sortiert nach <span className="font-medium text-ink-2">{sel[0]?.label ?? "–"}</span>
                      </span>
                    )}
                  />
                  <Button variant="ghost" size="icon-sm" onClick={() => toggleSort(sort)} aria-label={dir === "asc" ? "Aufsteigend sortiert – absteigend sortieren" : "Absteigend sortiert – aufsteigend sortieren"} title={dir === "asc" ? "Aufsteigend" : "Absteigend"}>
                    {dir === "asc" ? <ArrowUp /> : <ArrowDown />}
                  </Button>
                </div>
              </div>
              <ul aria-label="Tickets" aria-busy={tickets.isLoading || views.isLoading || undefined}>
                {tickets.isLoading || views.isLoading
                  ? Array.from({ length: 10 }, (_, i) => (
                      <li key={i} className="flex gap-3 border-b border-line py-2.5 pr-3 pl-3" aria-hidden>
                        <Skeleton className="size-3.5 self-center" />
                        <Skeleton className="size-8 shrink-0 self-center rounded-md sm:size-[38px]" />
                        <div className="flex-1 space-y-2">
                          <Skeleton className="h-3.5 w-3/5" />
                          <Skeleton className="h-3 w-2/5" />
                        </div>
                      </li>
                    ))
                  : items.map((ticket, index) => (
                      <RowComponent
                        key={ticket.id}
                        ticket={ticket}
                        selected={selected.has(ticket.id)}
                        focused={index === focusIndex}
                        meId={meta.data?.me.id}
                        onToggle={(shift) => toggle(index, shift)}
                        onOpen={() => open(ticket)}
                        onQuick={(changes) => quick.mutate({ id: ticket.id, changes })}
                        trash={trash}
                        onTrashAction={trashActions(ticket)}
                      />
                    ))}
              </ul>
            </>
          ) : (
            <table className="w-full table-fixed border-collapse text-left">
              <thead className="sticky top-0 z-10 bg-surface shadow-[inset_0_-1px_0_var(--line)]">
                <tr className="h-8 text-[12px] text-ink-3">
                  <th className="w-9 pl-3">
                    <Checkbox
                      checked={allSelected}
                      onChange={() => setSelected(allSelected ? new Set() : new Set(items.map((t) => t.id)))}
                      aria-label="Alle Tickets dieser Seite auswählen"
                      disabled={items.length === 0}
                    />
                  </th>
                  {columns.map((col) => (
                    <th key={col.key} className={cn("font-medium", col.className)} aria-sort={col.sort === sort ? (dir === "asc" ? "ascending" : "descending") : undefined}>
                      {col.sort ? (
                        <button type="button" onClick={() => toggleSort(col.sort!)} className={cn("inline-flex items-center gap-1 hover:text-ink", col.sort === sort && "text-ink")}>
                          {col.label}
                          {col.sort === sort ? dir === "asc" ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" /> : null}
                        </button>
                      ) : (
                        col.label
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {tickets.isLoading || views.isLoading
                  ? Array.from({ length: 12 }, (_, i) => (
                      <tr key={i} className="h-10 border-b border-line">
                        <td colSpan={columns.length + 1} className="px-3">
                          <Skeleton className="h-4" />
                        </td>
                      </tr>
                    ))
                  : items.map((ticket, index) => (
                      <TicketRow
                        key={ticket.id}
                        ticket={ticket}
                        selected={selected.has(ticket.id)}
                        focused={index === focusIndex}
                        meId={meta.data?.me.id}
                        onToggle={(shift) => toggle(index, shift)}
                        onOpen={() => open(ticket)}
                        onQuick={(changes) => quick.mutate({ id: ticket.id, changes })}
                        trash={trash}
                        onTrashAction={trashActions(ticket)}
                      />
                    ))}
              </tbody>
            </table>
          )}
          {tickets.isSuccess && items.length === 0 && trash ? (
            <EmptyState
              icon={<Trash2 />}
              title={hasAdHocFilter ? "Keine gelöschten Tickets für diese Filter" : "Der Papierkorb ist leer"}
              hint={`Gelöschte Tickets erscheinen hier und lassen sich ${meta.data?.trashRetentionDays ?? 30} Tage lang wiederherstellen.`}
              action={hasAdHocFilter ? <Button onClick={resetFilters}>Filter zurücksetzen</Button> : undefined}
            />
          ) : tickets.isSuccess && items.length === 0 ? (
            <EmptyState
              icon={<Inbox />}
              title={hasAdHocFilter ? "Keine Tickets für diese Filter" : "Keine Tickets in dieser Ansicht"}
              hint={hasAdHocFilter ? "Filter anpassen oder zurücksetzen, um mehr Tickets zu sehen." : "Sobald Tickets zu dieser Ansicht passen, erscheinen sie hier."}
              action={
                hasAdHocFilter ? (
                  <Button onClick={resetFilters}>Filter zurücksetzen</Button>
                ) : (
                  <Button variant="primary" onClick={() => router.push("/tickets/new")}>
                    <Plus /> Neues Ticket
                  </Button>
                )
              }
            />
          ) : null}
        </div>

        {/* Fuß */}
        <div className="flex h-9 shrink-0 items-center justify-between border-t border-line bg-surface px-3 text-[12px] text-ink-3 pointer-coarse:h-11">
          <span className="tnum">{total > 0 ? `${from}–${to} von ${total}` : ""}</span>
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="icon-sm" disabled={state.page <= 1} onClick={() => setState({ page: state.page - 1 }, false)} aria-label="Vorherige Seite">
              <ChevronLeft />
            </Button>
            <Button variant="ghost" size="icon-sm" disabled={to >= total} onClick={() => setState({ page: state.page + 1 }, false)} aria-label="Nächste Seite">
              <ChevronRight />
            </Button>
          </div>
        </div>
      </section>

      <SaveViewDialog
        open={saveOpen}
        onOpenChange={setSaveOpen}
        state={state}
        baseView={activeView}
        onSaved={(id) => {
          clearSearch();
          router.replace(`${pathname}?view=${id}`);
        }}
      />
    </div>
  );
}

/** Aufgaben (Checkliste) des Tickets: „☑ 2/5“ – erledigt von gesamt; grün, wenn alle erledigt. */
function TaskBadge({ tasks }: { tasks: { open: number; total: number } | null }) {
  if (!tasks || tasks.total === 0) return null;
  const done = tasks.total - tasks.open;
  return (
    <span
      className={cn("inline-flex shrink-0 items-center gap-1 text-[12px] tnum", tasks.open === 0 ? "text-ok" : "text-ink-3")}
      title={tasks.open === 0 ? `Alle ${tasks.total} Aufgaben erledigt` : `${done} von ${tasks.total} Aufgaben erledigt`}
      data-testid="task-badge"
    >
      <ListChecks className="size-3.5" aria-hidden />
      {done}/{tasks.total}
    </span>
  );
}
