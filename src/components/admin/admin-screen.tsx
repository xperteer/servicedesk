"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Mail, Pencil, Plus, Trash2 } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { CategoryLabel } from "@/components/common/badges";
import { Picker } from "@/components/common/picker";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Checkbox, Field, Input, NativeSelect, Textarea } from "@/components/ui/input";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/overlays";
import type { TicketPriority, UserRole } from "@/generated/prisma/enums";
import { auditActionLabel, describeAuditEntry } from "@/lib/audit-text";
import { apiFetch } from "@/lib/client/api";
import { showError, useMeta } from "@/lib/client/queries";
import { formatDateTime, formatMoney, parseMoneyToCents } from "@/lib/format";
import { PRIORITY_LABEL, PRIORITY_ORDER, ROLE_LABEL } from "@/lib/labels";
import { cn, type Serialized } from "@/lib/utils";
import { CATEGORY_COLORS } from "@/modules/catalog/schemas";
import type { CategoryItem, ServiceTypeItem, SlaPolicyItem } from "@/modules/catalog/service";
import type { AuditLogList, UserItem } from "@/modules/users/service";
import { AiTab } from "./ai-admin";
import { HolidaysPanel } from "./holidays-admin";
import { LexwareTab } from "./lexware-admin";
import { TeamViewerTab } from "./teamviewer-admin";
import { TeamsTab } from "./teams-admin";
import { ReleaseNotesTab } from "./release-notes-admin";
import { MailTab } from "./mail-admin";
import { RulesTab } from "./rules-admin";
import { AutoClosePanel } from "./rules-presets";
import { MacroManager } from "@/components/tickets/macro-picker";
import { MonitoringTab } from "./monitoring-admin";
import { McpTab } from "./mcp-admin";
import { ResolutionCodesTab } from "./resolution-admin";
import { bodyRow, headRow, Panel, th, useAdminList, useSave } from "./shared";

const euro = (cents: number | null | undefined) => (cents == null ? "" : (cents / 100).toFixed(2).replace(".", ","));

// ───────────────────────────── Benutzer ─────────────────────────────

type UserDto = Serialized<UserItem>;

/** Formular im Dialog. Der Dialoginhalt wird bei jedem Öffnen neu aufgebaut – der Zustand startet daher immer frisch. */
function UserForm({ user, onClose }: { user?: UserDto; onClose: () => void }) {
  const meta = useMeta();
  const [form, setForm] = React.useState({
    email: user?.email ?? "",
    name: user?.name ?? "",
    jobTitle: user?.jobTitle ?? "",
    phone: user?.phone ?? "",
    mobile: user?.mobile ?? "",
    role: (user?.role ?? "AGENT") as UserRole,
    isActive: user?.isActive ?? true,
    restricted: user?.restrictedToOrganizations ?? false,
    organizationIds: user?.organizationIds ?? ([] as string[]),
  });
  const canInvite = meta.data?.invitationsAvailable ?? false;
  const [invite, setInvite] = React.useState(true);
  const saved = useSave("users", onClose, user ? "Benutzer gespeichert" : "Benutzer angelegt");
  const save = useMutation({
    mutationFn: async () => {
      const body = { name: form.name, jobTitle: form.jobTitle, phone: form.phone, mobile: form.mobile, role: form.role, isActive: form.isActive, restrictedToOrganizations: form.restricted, organizationIds: form.restricted ? form.organizationIds : [] };
      if (user) return apiFetch(`/api/v1/admin/users/${user.id}`, { method: "PATCH", body });
      const created = await apiFetch<{ id: string }>("/api/v1/admin/users", { method: "POST", body: { ...body, email: form.email } });
      if (invite && canInvite) {
        // Der Benutzer ist angelegt; scheitert nur die Einladung, bleibt er bestehen – sie lässt sich in der Liste erneut senden.
        try {
          await apiFetch(`/api/v1/admin/users/${created.id}/invite`, { method: "POST" });
          toast.success(`Einladung an ${form.email} gesendet`);
        } catch (err) {
          toast.error(`Benutzer angelegt, Einladung nicht gesendet: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      return created;
    },
    ...saved,
  });
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-3">
      <Field label="E-Mail">
        <Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required disabled={Boolean(user)} autoFocus={!user} />
      </Field>
      <Field label="Name">
        <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required minLength={2} maxLength={120} />
      </Field>
      <Field label="Position" hint="Für die E-Mail-Signatur, z. B. „SAP-Berater“.">
        <Input value={form.jobTitle} onChange={(e) => setForm({ ...form, jobTitle: e.target.value })} maxLength={120} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Telefon">
          <Input type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} maxLength={40} placeholder="+49 …" />
        </Field>
        <Field label="Mobil">
          <Input type="tel" value={form.mobile} onChange={(e) => setForm({ ...form, mobile: e.target.value })} maxLength={40} placeholder="+49 …" />
        </Field>
      </div>
      <Field label="Rolle" hint="Administratoren verwalten Verträge, Stammdaten, Benutzer und Abrechnungsexporte.">
        <NativeSelect value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as UserRole })}>
          {(Object.keys(ROLE_LABEL) as UserRole[]).map((r) => (
            <option key={r} value={r}>{ROLE_LABEL[r]}</option>
          ))}
        </NativeSelect>
      </Field>
      {form.role === "AGENT" ? (
        <div className="space-y-2">
          <label className="flex items-center gap-2">
            <Checkbox checked={form.restricted} onChange={(e) => setForm({ ...form, restricted: e.target.checked })} /> Zugriff auf bestimmte Kunden beschränken
          </label>
          {form.restricted ? (
            <Picker multiple label="Zugängliche Kunden" placeholder="Kunden auswählen" options={meta.data?.organizations.map((o) => ({ value: o.id, label: o.name })) ?? []} value={form.organizationIds} onChange={(v) => setForm({ ...form, organizationIds: v })} className="h-auto min-h-8 py-1" />
          ) : null}
        </div>
      ) : null}
      {!user ? (
        <label className={cn("flex items-center gap-2", !canInvite && "text-ink-3")} title={canInvite ? undefined : "Nur mit E-Mail-Anbindung (Verwaltung → E-Mail)"}>
          <Checkbox checked={invite && canInvite} disabled={!canInvite} onChange={(e) => setInvite(e.target.checked)} /> Einladung per E-Mail senden (Adresse des ServiceDesk, Anmeldung mit Microsoft)
        </label>
      ) : null}
      {user ? (
        <label className="flex items-center gap-2">
          <Checkbox checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} /> Aktiv (deaktivierte Benutzer werden sofort abgemeldet)
        </label>
      ) : null}
      <ErrorNote error={save.error} />
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>Abbrechen</Button>
        <Button type="submit" variant="primary" disabled={save.isPending}>{user ? "Benutzer speichern" : "Benutzer anlegen"}</Button>
      </DialogFooter>
    </form>
  );
}

function UserDialog({ state, onClose }: { state: { open: boolean; user?: UserDto }; onClose: () => void }) {
  return (
    <Dialog open={state.open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={state.user ? "Benutzer bearbeiten" : "Benutzer anlegen"} description="Die Anmeldung erfolgt über Microsoft Entra ID mit derselben E-Mail-Adresse.">
        <UserForm user={state.user} onClose={onClose} />
      </DialogContent>
    </Dialog>
  );
}

function UsersTab() {
  const users = useAdminList<UserDto[]>("users", "/api/v1/admin/users");
  const [dialog, setDialog] = React.useState<{ open: boolean; user?: UserDto }>({ open: false });
  const meta = useMeta();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const invite = useMutation({
    mutationFn: (u: UserDto) => apiFetch(`/api/v1/admin/users/${u.id}/invite`, { method: "POST" }),
    onSuccess: (_data, u) => {
      toast.success(`Einladung an ${u.email} gesendet`);
      void qc.invalidateQueries({ queryKey: ["admin", "users"] });
    },
    onError: showError,
  });
  return (
    <Panel title="Benutzer" description="Es gibt keine offene Registrierung. Nur hier angelegte Benutzer können sich anmelden." action={<Button variant="primary" size="sm" onClick={() => setDialog({ open: true })}><Plus /> Benutzer anlegen</Button>}>
      <ErrorNote error={users.error} className="m-3" />
      {users.isLoading ? <Skeleton className="m-4 h-20" /> : null}
      <table className="w-full min-w-[640px] border-collapse text-left">
        <thead>
          <tr className={headRow}>
            <th className={cn(th, "pl-4")}>Name</th>
            <th className={th}>E-Mail</th>
            <th className={th}>Rolle</th>
            <th className={th}>Kundenzugriff</th>
            <th className={th}>Letzte Anmeldung</th>
            <th className="w-10" />
          </tr>
        </thead>
        <tbody>
          {users.data?.map((u) => (
            <tr key={u.id} className={cn(bodyRow, !u.isActive && "text-ink-3")}>
              <td className="pl-4 font-medium">
                {u.name}
                {!u.isActive ? <span className="ml-2 text-[12px] font-normal">deaktiviert</span> : null}
              </td>
              <td className="text-ink-2">{u.email}</td>
              <td>{ROLE_LABEL[u.role]}</td>
              <td className="text-ink-2">{u.role === "ADMIN" || !u.restrictedToOrganizations ? "Alle Kunden" : `${u.organizationIds.length} Kunde(n)`}</td>
              <td className="text-ink-2">
                {u.lastLoginAt ? formatDateTime(u.lastLoginAt) : "noch nie"}
                {!u.lastLoginAt && u.invitedAt ? <span className="block text-[12px] text-ink-3">eingeladen {formatDateTime(u.invitedAt)}</span> : null}
              </td>
              <td className="pr-2 text-right whitespace-nowrap">
                {meta.data?.invitationsAvailable && u.isActive ? (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    disabled={invite.isPending}
                    title={u.invitedAt ? `Zuletzt eingeladen ${formatDateTime(u.invitedAt)}` : "Einladung per E-Mail senden"}
                    aria-label={`Einladung an ${u.name} senden`}
                    onClick={async () => {
                      if (await confirm({ title: `Einladung an ${u.name} senden?`, description: `E-Mail an ${u.email} mit der Adresse des ServiceDesk und dem Hinweis, sich mit dem Microsoft-Konto anzumelden.`, confirmLabel: "Einladung senden" })) invite.mutate(u);
                    }}
                  >
                    <Mail />
                  </Button>
                ) : null}
                <Button variant="ghost" size="icon-sm" onClick={() => setDialog({ open: true, user: u })} aria-label={`${u.name} bearbeiten`}><Pencil /></Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <UserDialog state={dialog} onClose={() => setDialog((d) => ({ ...d, open: false }))} />
    </Panel>
  );
}

// ───────────────────────────── Kategorien ─────────────────────────────

type CategoryDto = Serialized<CategoryItem>;

type CategoryColor = (typeof CATEGORY_COLORS)[number];

function CategoryForm({ item, onClose }: { item?: CategoryDto; onClose: () => void }) {
  const [form, setForm] = React.useState({ name: item?.name ?? "", color: (item?.color ?? "slate") as CategoryColor, isActive: item?.isActive ?? true });
  const save = useMutation({
    mutationFn: () => (item ? apiFetch(`/api/v1/admin/categories/${item.id}`, { method: "PATCH", body: form }) : apiFetch("/api/v1/admin/categories", { method: "POST", body: form })),
    ...useSave("categories", onClose, "Kategorie gespeichert"),
  });
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-3">
      <Field label="Name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required minLength={2} maxLength={80} autoFocus /></Field>
      <Field label="Farbe">
        <NativeSelect value={form.color} onChange={(e) => setForm({ ...form, color: e.target.value as CategoryColor })}>
          {CATEGORY_COLORS.map((c) => (<option key={c} value={c}>{c}</option>))}
        </NativeSelect>
      </Field>
      {item ? <label className="flex items-center gap-2"><Checkbox checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} /> Aktiv (für neue Tickets auswählbar)</label> : null}
      <ErrorNote error={save.error} />
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>Abbrechen</Button>
        <Button type="submit" variant="primary" disabled={save.isPending}>Kategorie speichern</Button>
      </DialogFooter>
    </form>
  );
}

function CategoriesTab() {
  const categories = useAdminList<CategoryDto[]>("categories", "/api/v1/admin/categories");
  const [dialog, setDialog] = React.useState<{ open: boolean; item?: CategoryDto }>({ open: false });
  const close = () => setDialog((d) => ({ ...d, open: false }));
  return (
    <Panel title="Kategorien" description="Fachliche Einordnung der Tickets, z. B. nach Produkt oder Technologie." action={<Button variant="primary" size="sm" onClick={() => setDialog({ open: true })}><Plus /> Kategorie anlegen</Button>}>
      <ErrorNote error={categories.error} className="m-3" />
      <table className="w-full border-collapse text-left">
        <thead>
          <tr className={headRow}>
            <th className={cn(th, "pl-4")}>Kategorie</th>
            <th className={cn(th, "text-right")}>Tickets</th>
            <th className={cn(th, "pl-6")}>Status</th>
            <th className="w-10" />
          </tr>
        </thead>
        <tbody>
          {categories.data?.map((c) => (
            <tr key={c.id} className={cn(bodyRow, !c.isActive && "text-ink-3")}>
              <td className="pl-4"><CategoryLabel category={c} /></td>
              <td className="tnum text-right">{c._count.tickets}</td>
              <td className="pl-6">{c.isActive ? "Aktiv" : "Inaktiv"}</td>
              <td className="pr-2 text-right"><Button variant="ghost" size="icon-sm" onClick={() => setDialog({ open: true, item: c })} aria-label={`${c.name} bearbeiten`}><Pencil /></Button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <Dialog open={dialog.open} onOpenChange={(o) => !o && close()}>
        <DialogContent title={dialog.item ? "Kategorie bearbeiten" : "Kategorie anlegen"}>
          <CategoryForm item={dialog.item} onClose={close} />
        </DialogContent>
      </Dialog>
    </Panel>
  );
}

// ───────────────────────────── Leistungsarten ─────────────────────────────

type ServiceTypeDto = Serialized<ServiceTypeItem>;

function ServiceTypeForm({ item, onClose }: { item?: ServiceTypeDto; onClose: () => void }) {
  const [form, setForm] = React.useState({ name: item?.name ?? "", code: item?.code ?? "", rate: euro(item?.defaultHourlyRateCents), billableByDefault: item?.billableByDefault ?? true, isActive: item?.isActive ?? true });
  const save = useMutation({
    mutationFn: () => {
      const rate = form.rate.trim() ? parseMoneyToCents(form.rate) : null;
      if (form.rate.trim() && rate === null) throw new Error("Der Stundensatz ist keine gültige Zahl.");
      const body = { name: form.name, code: form.code || null, defaultHourlyRateCents: rate, billableByDefault: form.billableByDefault, isActive: form.isActive };
      return item ? apiFetch(`/api/v1/admin/service-types/${item.id}`, { method: "PATCH", body }) : apiFetch("/api/v1/admin/service-types", { method: "POST", body });
    },
    ...useSave("service-types", onClose, "Leistungsart gespeichert"),
  });
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-3">
      <Field label="Name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required minLength={2} maxLength={80} autoFocus /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Code" hint="z. B. Artikelnummer in SAP Business One"><Input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} maxLength={40} /></Field>
        <Field label="Standardsatz (EUR)"><Input value={form.rate} onChange={(e) => setForm({ ...form, rate: e.target.value })} inputMode="decimal" placeholder="120,00" /></Field>
      </div>
      <label className="flex items-center gap-2"><Checkbox checked={form.billableByDefault} onChange={(e) => setForm({ ...form, billableByDefault: e.target.checked })} /> Standardmäßig abrechenbar</label>
      {item ? <label className="flex items-center gap-2"><Checkbox checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} /> Aktiv</label> : null}
      <ErrorNote error={save.error} />
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>Abbrechen</Button>
        <Button type="submit" variant="primary" disabled={save.isPending}>Leistungsart speichern</Button>
      </DialogFooter>
    </form>
  );
}

function ServiceTypesTab() {
  const types = useAdminList<ServiceTypeDto[]>("service-types", "/api/v1/admin/service-types");
  const [dialog, setDialog] = React.useState<{ open: boolean; item?: ServiceTypeDto }>({ open: false });
  const close = () => setDialog((d) => ({ ...d, open: false }));
  return (
    <Panel title="Leistungsarten" description="Art der erbrachten Leistung je Zeitbuchung. Der Code erscheint im Abrechnungsexport." action={<Button variant="primary" size="sm" onClick={() => setDialog({ open: true })}><Plus /> Leistungsart anlegen</Button>}>
      <ErrorNote error={types.error} className="m-3" />
      <table className="w-full border-collapse text-left">
        <thead>
          <tr className={headRow}>
            <th className={cn(th, "pl-4")}>Leistungsart</th>
            <th className={th}>Code</th>
            <th className={cn(th, "text-right")}>Standardsatz</th>
            <th className={cn(th, "pl-6")}>Abrechenbar</th>
            <th className={cn(th, "text-right")}>Buchungen</th>
            <th className="w-10" />
          </tr>
        </thead>
        <tbody>
          {types.data?.map((s) => (
            <tr key={s.id} className={cn(bodyRow, !s.isActive && "text-ink-3")}>
              <td className="pl-4 font-medium">{s.name}{!s.isActive ? <span className="ml-2 text-[12px] font-normal">inaktiv</span> : null}</td>
              <td className="font-mono text-[12px] text-ink-2">{s.code ?? "–"}</td>
              <td className="tnum text-right">{formatMoney(s.defaultHourlyRateCents)}</td>
              <td className="pl-6">{s.billableByDefault ? "Ja" : "Nein"}</td>
              <td className="tnum text-right">{s._count.timeEntries}</td>
              <td className="pr-2 text-right"><Button variant="ghost" size="icon-sm" onClick={() => setDialog({ open: true, item: s })} aria-label={`${s.name} bearbeiten`}><Pencil /></Button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <Dialog open={dialog.open} onOpenChange={(o) => !o && close()}>
        <DialogContent title={dialog.item ? "Leistungsart bearbeiten" : "Leistungsart anlegen"}>
          <ServiceTypeForm item={dialog.item} onClose={close} />
        </DialogContent>
      </Dialog>
    </Panel>
  );
}

// ───────────────────────────── SLA-Richtlinien ─────────────────────────────

type SlaDto = Serialized<SlaPolicyItem>;
const WEEKDAYS = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
const toTime = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const fromTime = (value: string) => {
  const [h, m] = value.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};
/** Das Zeitfeld kennt kein „24:00“ – ein Ende um 00:00 Uhr bedeutet Tagesende (1440 Minuten). */
const endToInput = (minutes: number) => toTime(minutes % 1440);
const endFromInput = (value: string) => fromTime(value) || 1440;
const hoursText = (minutes: number) => String(minutes / 60).replace(".", ",");

function initialSlaForm(item?: SlaDto) {
  const targets = Object.fromEntries(PRIORITY_ORDER.map((p) => [p, { fr: "", res: "" }])) as Record<TicketPriority, { fr: string; res: string }>;
  item?.targets.forEach((t) => (targets[t.priority] = { fr: hoursText(t.firstResponseMinutes), res: hoursText(t.resolutionMinutes) }));
  return {
    name: item?.name ?? "",
    description: item?.description ?? "",
    isDefault: item?.isDefault ?? false,
    timezone: item?.timezone ?? "Europe/Berlin",
    workdays: item?.workdays ?? [1, 2, 3, 4, 5],
    start: toTime(item?.dayStartMinutes ?? 480),
    end: endToInput(item?.dayEndMinutes ?? 1020),
    observeHolidays: item?.observeHolidays ?? true,
    targets,
  };
}

function SlaForm({ item, onClose }: { item?: SlaDto; onClose: () => void }) {
  const [form, setForm] = React.useState(() => initialSlaForm(item));
  const save = useMutation({
    mutationFn: () => {
      const targets = PRIORITY_ORDER.filter((p) => form.targets[p].fr.trim() || form.targets[p].res.trim()).map((priority) => {
        const fr = Number(form.targets[priority].fr.replace(",", "."));
        const res = Number(form.targets[priority].res.replace(",", "."));
        if (!(fr > 0) || !(res > 0)) throw new Error(`Bitte für „${PRIORITY_LABEL[priority]}“ beide Fristen als Stunden angeben.`);
        return { priority, firstResponseMinutes: Math.round(fr * 60), resolutionMinutes: Math.round(res * 60) };
      });
      const dayStartMinutes = fromTime(form.start);
      const dayEndMinutes = endFromInput(form.end);
      if (form.workdays.length === 0) throw new Error("Bitte mindestens einen Wochentag als Arbeitstag wählen.");
      if (dayEndMinutes <= dayStartMinutes) throw new Error("Das Ende der Geschäftszeit muss nach dem Beginn liegen. Für durchgehende Geschäftszeit: Beginn 00:00 und Ende 00:00.");
      if (targets.length === 0) throw new Error("Bitte für mindestens eine Priorität Fristen angeben.");
      const body = { name: form.name, description: form.description || null, isDefault: form.isDefault, timezone: form.timezone, workdays: [...form.workdays].sort(), dayStartMinutes, dayEndMinutes, observeHolidays: form.observeHolidays, targets };
      return item ? apiFetch(`/api/v1/admin/sla-policies/${item.id}`, { method: "PUT", body }) : apiFetch("/api/v1/admin/sla-policies", { method: "POST", body });
    },
    ...useSave("sla", onClose, "SLA-Richtlinie gespeichert"),
  });
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required minLength={2} maxLength={80} autoFocus /></Field>
        <Field label="Zeitzone"><Input value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })} required /></Field>
        <Field label="Beschreibung" className="sm:col-span-2"><Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} rows={2} maxLength={500} /></Field>
      </div>
      <fieldset>
        <legend className="mb-2 font-semibold">Geschäftszeiten</legend>
        <div className="flex flex-wrap items-end gap-4">
          <Field label="Beginn"><Input type="time" value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} required className="w-28" /></Field>
          <Field label="Ende" hint="00:00 = bis Tagesende"><Input type="time" value={form.end} onChange={(e) => setForm({ ...form, end: e.target.value })} required className="w-28" /></Field>
          <div className="flex gap-2.5 pb-1.5">
            {WEEKDAYS.map((label, i) => (
              <label key={label} className="flex items-center gap-1">
                <Checkbox checked={form.workdays.includes(i + 1)} onChange={(e) => setForm({ ...form, workdays: e.target.checked ? [...form.workdays, i + 1] : form.workdays.filter((d) => d !== i + 1) })} /> {label}
              </label>
            ))}
          </div>
        </div>
        <label className="mt-2.5 flex items-center gap-2">
          <Checkbox checked={form.observeHolidays} onChange={(e) => setForm({ ...form, observeHolidays: e.target.checked })} /> Feiertage berücksichtigen (an Feiertagen ruht die Uhr – siehe „Feiertage“ unten)
        </label>
      </fieldset>
      <fieldset>
        <legend className="mb-2 font-semibold">Fristen je Priorität (in Geschäftsstunden)</legend>
        <table className="w-full max-w-md border-collapse text-left">
          <thead>
            <tr className="text-[12px] text-ink-3">
              <th className="pb-1 font-medium">Priorität</th>
              <th className="pb-1 font-medium">Erste Reaktion</th>
              <th className="pb-1 font-medium">Lösung</th>
            </tr>
          </thead>
          <tbody>
            {[...PRIORITY_ORDER].reverse().map((p) => (
              <tr key={p}>
                <td className="py-1 pr-3">{PRIORITY_LABEL[p]}</td>
                <td className="py-1 pr-3"><Input aria-label={`Reaktionszeit ${PRIORITY_LABEL[p]} in Stunden`} value={form.targets[p].fr} onChange={(e) => setForm({ ...form, targets: { ...form.targets, [p]: { ...form.targets[p], fr: e.target.value } } })} inputMode="decimal" className="w-24" /></td>
                <td className="py-1"><Input aria-label={`Lösungszeit ${PRIORITY_LABEL[p]} in Stunden`} value={form.targets[p].res} onChange={(e) => setForm({ ...form, targets: { ...form.targets, [p]: { ...form.targets[p], res: e.target.value } } })} inputMode="decimal" className="w-24" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </fieldset>
      <label className="flex items-center gap-2"><Checkbox checked={form.isDefault} onChange={(e) => setForm({ ...form, isDefault: e.target.checked })} /> Standard-Richtlinie (gilt für Tickets ohne Vertrag oder ohne eigene Richtlinie)</label>
      <ErrorNote error={save.error} />
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>Abbrechen</Button>
        <Button type="submit" variant="primary" disabled={save.isPending}>Richtlinie speichern</Button>
      </DialogFooter>
    </form>
  );
}

function SlaDialog({ state, onClose }: { state: { open: boolean; item?: SlaDto }; onClose: () => void }) {
  return (
    <Dialog open={state.open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={state.item ? "SLA-Richtlinie bearbeiten" : "SLA-Richtlinie anlegen"} description="Fristen laufen nur innerhalb der Geschäftszeiten. Änderungen gelten für neue Tickets und bei Neuberechnung." wide>
        <SlaForm item={state.item} onClose={onClose} />
      </DialogContent>
    </Dialog>
  );
}

function SlaTab() {
  const qc = useQueryClient();
  const policies = useAdminList<SlaDto[]>("sla", "/api/v1/admin/sla-policies");
  const [dialog, setDialog] = React.useState<{ open: boolean; item?: SlaDto }>({ open: false });
  const confirm = useConfirm();
  const remove = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/admin/sla-policies/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["admin", "sla"] });
      void qc.invalidateQueries({ queryKey: ["meta"] });
      toast.success("SLA-Richtlinie gelöscht");
    },
    onError: showError,
  });
  return (
    <div className="space-y-5">
    <Panel title="SLA-Richtlinien" description="Reaktions- und Lösungsfristen je Priorität. Die Zuordnung erfolgt über den Supportvertrag." action={<Button variant="primary" size="sm" onClick={() => setDialog({ open: true })}><Plus /> Richtlinie anlegen</Button>}>
      <ErrorNote error={policies.error} className="m-3" />
      <ul>
        {policies.data?.map((p) => (
          <li key={p.id} className="border-b border-line px-4 py-3 last:border-b-0">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-medium">
                  {p.name}
                  {p.isDefault ? <span className="ml-2 rounded bg-accent-soft px-1.5 py-0.5 text-[11px] font-medium text-accent">Standard</span> : null}
                </p>
                <p className="text-[12px] text-ink-3">
                  {p.workdays.map((d) => WEEKDAYS[d - 1]).join(", ")} {p.dayStartMinutes === 0 && p.dayEndMinutes === 1440 ? "ganztägig" : `${toTime(p.dayStartMinutes)}–${toTime(p.dayEndMinutes)} Uhr`} ({p.timezone}), {p.observeHolidays ? "ohne Feiertage" : "auch an Feiertagen"}, {p._count.contracts} Vertrag/Verträge
                </p>
              </div>
              <div className="flex shrink-0 gap-0.5">
                <Button variant="ghost" size="icon-sm" onClick={() => setDialog({ open: true, item: p })} aria-label={`${p.name} bearbeiten`}><Pencil /></Button>
                <Button variant="ghost" size="icon-sm" disabled={p.isDefault || p._count.contracts > 0} onClick={async () => {
                  if (await confirm({ title: `SLA-Richtlinie „${p.name}“ löschen?`, description: "Bereits berechnete Fristen bestehender Tickets bleiben erhalten.", confirmLabel: "Richtlinie löschen", danger: true })) remove.mutate(p.id);
                }} aria-label={`${p.name} löschen`}><Trash2 /></Button>
              </div>
            </div>
            <dl className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-[12px]">
              {[...PRIORITY_ORDER].reverse().map((prio) => {
                const t = p.targets.find((x) => x.priority === prio);
                return (
                  <div key={prio}>
                    <dt className="text-ink-3">{PRIORITY_LABEL[prio]}</dt>
                    <dd className="tnum">{t ? `Reaktion ${hoursText(t.firstResponseMinutes)} h, Lösung ${hoursText(t.resolutionMinutes)} h` : "keine Frist"}</dd>
                  </div>
                );
              })}
            </dl>
          </li>
        ))}
      </ul>
      <SlaDialog state={dialog} onClose={() => setDialog((d) => ({ ...d, open: false }))} />
    </Panel>
    <HolidaysPanel />
    </div>
  );
}

// ───────────────────────────── Audit-Log ─────────────────────────────

type AuditDto = Serialized<AuditLogList>;

function AuditTab() {
  const [page, setPage] = React.useState(1);
  const [action, setAction] = React.useState("");
  const audit = useQuery({ queryKey: ["admin", "audit", page, action], queryFn: () => apiFetch<AuditDto>("/api/v1/admin/audit", { query: { page, pageSize: 50, action: action || undefined } }) });
  const total = audit.data?.total ?? 0;
  return (
    <Panel
      title="Audit-Log"
      description="Unveränderliches Protokoll aller Änderungen, Anmeldungen und Exporte."
      action={
        <NativeSelect aria-label="Bereich filtern" value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }} className="w-44">
          <option value="">Alle Bereiche</option>
          <option value="auth.">Anmeldungen</option>
          <option value="ticket.">Tickets</option>
          <option value="comment.">Nachrichten</option>
          <option value="time_entry.">Zeitbuchungen</option>
          <option value="export.">Exporte</option>
          <option value="attachment.">Anhänge</option>
          <option value="mail.">E-Mail</option>
          <option value="lexware.">Lexware Office</option>
          <option value="teamviewer.">TeamViewer</option>
          <option value="teams.">Teams</option>
          <option value="releasenote.">Versionshinweise</option>
          <option value="remote.">Fernwartung</option>
          <option value="ai.">KI</option>
          <option value="monitoring.">Monitoring</option>
          <option value="knowledge.">Wissensartikel</option>
          <option value="reply_template.">Antwortvorlagen</option>
          <option value="rule.">Regeln</option>
          <option value="macro.">Makros</option>
          <option value="organization.">Kunden</option>
          <option value="contract.">Verträge</option>
          <option value="user.">Benutzer</option>
        </NativeSelect>
      }
    >
      <ErrorNote error={audit.error} className="m-3" />
      {audit.isLoading ? <Skeleton className="m-4 h-32" /> : null}
      <table className="w-full min-w-[720px] border-collapse text-left">
        <thead>
          <tr className={headRow}>
            <th className={cn(th, "w-36 pl-4")}>Zeitpunkt</th>
            <th className={cn(th, "w-40")}>Akteur</th>
            <th className={cn(th, "w-44")}>Aktion</th>
            <th className={cn(th, "w-20")}>Ticket</th>
            <th className={th}>Details</th>
          </tr>
        </thead>
        <tbody>
          {audit.data?.items.map((e) => (
            <tr key={e.id} className="border-b border-line align-top last:border-b-0">
              <td className="tnum py-1.5 pl-4 text-ink-2">{formatDateTime(e.at)}</td>
              <td className="py-1.5">{e.actorName}</td>
              {/* Lesbare Bezeichnung; der technische Aktionscode bleibt als Tooltip nachvollziehbar. */}
              <td className="py-1.5 text-ink-2" title={e.action}>{auditActionLabel(e.action)}</td>
              <td className="tnum py-1.5 text-ink-2">{e.ticketNumber ? `#${e.ticketNumber}` : "–"}</td>
              <td className="py-1.5 pr-4 text-[12px] text-ink-2">{describeAuditEntry(e) || "–"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex items-center justify-between border-t border-line px-4 py-1.5 text-[12px] text-ink-3">
        <span className="tnum">{total > 0 ? `${(page - 1) * 50 + 1}–${Math.min(total, page * 50)} von ${total}` : "Keine Einträge"}</span>
        <div className="flex gap-1">
          <Button variant="ghost" size="icon-sm" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="Vorherige Seite"><ChevronLeft /></Button>
          <Button variant="ghost" size="icon-sm" disabled={page * 50 >= total} onClick={() => setPage(page + 1)} aria-label="Nächste Seite"><ChevronRight /></Button>
        </div>
      </div>
    </Panel>
  );
}

// ───────────────────────────── Makros ─────────────────────────────

function MacrosTab() {
  return (
    <Panel title="Makros" description="Geteilte Makros stehen allen Mitarbeitern im Ticket zur Verfügung (Schaltfläche „Makro“, Taste M). Persönliche Makros pflegt jeder selbst über die Makro-Auswahl.">
      <div className="p-4 max-sm:p-3">
        <MacroManager />
      </div>
    </Panel>
  );
}

// ───────────────────────────── Bildschirm ─────────────────────────────


/** Regeln samt Frist für das Schließen gelöster Tickets. */
function RulesWithSettings() {
  return (
    <div className="space-y-4">
      <RulesTab />
      <AutoClosePanel />
    </div>
  );
}

const TABS = [
  { key: "users", label: "Benutzer", component: UsersTab },
  { key: "categories", label: "Kategorien", component: CategoriesTab },
  { key: "resolution-codes", label: "Lösungsarten", component: ResolutionCodesTab },
  { key: "service-types", label: "Leistungsarten", component: ServiceTypesTab },
  { key: "sla", label: "SLA", component: SlaTab },
  { key: "rules", label: "Regeln", component: RulesWithSettings },
  { key: "macros", label: "Makros", component: MacrosTab },
  { key: "mail", label: "E-Mail", component: MailTab },
  { key: "lexware", label: "Lexware Office", component: LexwareTab },
  { key: "teamviewer", label: "TeamViewer", component: TeamViewerTab },
  { key: "teams", label: "Teams", component: TeamsTab },
  { key: "release-notes", label: "Versionshinweise", component: ReleaseNotesTab },
  { key: "ai", label: "KI", component: AiTab },
  { key: "monitoring", label: "Monitoring", component: MonitoringTab },
  { key: "mcp", label: "MCP-Zugang", component: McpTab },
  { key: "audit", label: "Audit-Log", component: AuditTab },
] as const;

type TabKey = (typeof TABS)[number]["key"];

/** `initialTab`: aus `?tab=` (z. B. Link „Zur Verwaltung“ im Monitoring); Unbekanntes führt zu „Benutzer“. */
export function AdminScreen({ initialTab }: { initialTab?: string }) {
  const [tab, setTab] = React.useState<TabKey>(() => TABS.find((t) => t.key === initialTab)?.key ?? "users");
  const Active = TABS.find((t) => t.key === tab)!.component;
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-4 border-b border-line bg-surface px-4">
        <h1 className="py-2 text-[15px] font-semibold">Verwaltung</h1>
        <div role="tablist" aria-label="Verwaltungsbereich" className="scroll-thin flex self-stretch overflow-x-auto">
          {TABS.map((t) => (
            <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)} className={cn("shrink-0 px-3 text-ink-2 hover:text-ink", tab === t.key && "font-medium text-ink shadow-[inset_0_-2px_0_var(--accent)]")}>
              {t.label}
            </button>
          ))}
        </div>
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-5xl px-5 py-5">
          <Active />
        </div>
      </div>
    </div>
  );
}
