"use client";

import { Copy, Download, KeyRound, Lock, LockOpen, Mail, Pencil, Plus, Server, Trash2 } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { MonitorStateBadge } from "@/components/monitoring/monitoring-screen";
import { Button, buttonVariants } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Checkbox, Field, Input, NativeSelect } from "@/components/ui/input";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/overlays";
import type { MonitorCheckType, TicketPriority } from "@/generated/prisma/enums";
import {
  useCreateAgent,
  useCreateCheck,
  useCreateEnrollKey,
  useCreateMaintenance,
  useDeleteAgent,
  useDeleteCheck,
  useDeleteMaintenance,
  useMonitoringAdmin,
  useRenewEnrollment,
  useRevokeEnrollKey,
  useUpdateAgent,
  useUpdateCheck,
  useUpdateMonitorSettings,
  type EnrollKeyResultDto,
  type EnrollmentDto,
  type MonitorAdminAgentDto,
  type MonitorAdminCheckDto,
  type MonitoringAdminDto,
} from "@/lib/client/monitoring";
import { showError, useMeta } from "@/lib/client/queries";
import { formatDateTime, formatRelative, fromLocalInputValue, toLocalInputValue } from "@/lib/format";
import { PRIORITY_LABEL, PRIORITY_ORDER } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { CHECK_TYPE_LABEL } from "@/modules/monitoring/schemas";
import { Panel } from "./shared";

const code = "rounded bg-surface-2 px-1 font-mono text-[12px]";

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${what} kopiert`);
  } catch {
    toast.error("Kopieren nicht möglich – bitte von Hand markieren.");
  }
}

// ───────────────────────────── Vorgaben ─────────────────────────────

function SettingsPanel({ data }: { data: MonitoringAdminDto }) {
  const update = useUpdateMonitorSettings();
  const [priority, setPriority] = React.useState<TicketPriority>(data.settings.ticketPriority);
  const [threshold, setThreshold] = React.useState(String(data.settings.failureThreshold));
  const [autoUpdate, setAutoUpdate] = React.useState(data.settings.agentAutoUpdate);
  const dirty = priority !== data.settings.ticketPriority || threshold !== String(data.settings.failureThreshold) || autoUpdate !== data.settings.agentAutoUpdate;
  return (
    <Panel title="Vorgaben" description="Gelten für alle Prüfungen ohne eigene Einstellung.">
      <form
        className="flex flex-wrap items-end gap-4 px-4 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          update.mutate({ ticketPriority: priority, failureThreshold: Number(threshold), agentAutoUpdate: autoUpdate }, { onSuccess: () => toast.success("Vorgaben gespeichert"), onError: showError });
        }}
      >
        <Field label="Priorität der Tickets bei Ausfall" className="w-56">
          <NativeSelect value={priority} onChange={(e) => setPriority(e.target.value as TicketPriority)}>
            {PRIORITY_ORDER.map((p) => (
              <option key={p} value={p}>
                {PRIORITY_LABEL[p]}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Fehlschläge in Folge bis „Störung“" className="w-56">
          <Input type="number" min={1} max={20} value={threshold} onChange={(e) => setThreshold(e.target.value)} required />
        </Field>
        <label className="flex h-8 items-center gap-2 text-[13px]">
          <Checkbox checked={autoUpdate} onChange={(e) => setAutoUpdate(e.target.checked)} data-testid="agent-auto-update" />
          Agenten automatisch aktualisieren
        </label>
        <Button type="submit" variant="primary" disabled={!dirty || update.isPending}>
          Vorgaben speichern
        </Button>
      </form>
      <p className="border-t border-line px-4 py-2 text-[12px] text-ink-3">
        Ein Agent gilt als offline, wenn er sich 3 Minuten lang nicht meldet. Bei einem Ausfall entsteht ein internes Ticket (Kanal „Monitoring“, ohne E-Mail an den Kunden) und eine Benachrichtigung an alle mit Zugriff auf den Kunden; bei Wiederherstellung folgt ein Vermerk im Ticket.
        {" "}
        {data.release
          ? `Automatische Aktualisierung: Agenten holen sich Version ${data.release.version} selbst vom ServiceDesk (geprüft per SHA-256) und starten ihren Dienst neu – ohne Zutun beim Kunden.`
          : "Automatische Aktualisierung: Dieser ServiceDesk liefert derzeit keine Agent-Dateien aus."}
      </p>
    </Panel>
  );
}

// ───────────────────────────── Einrichtungscode ─────────────────────────────

type EnrollmentView = { title: string; subtitle: string; multi: boolean; maxAgents?: number; enrollment: EnrollmentDto["enrollment"] };

const fromAgent = (r: EnrollmentDto): EnrollmentView => ({ title: "Einrichtungscode", subtitle: `${r.agent.name} – ${r.agent.organization.name}`, multi: false, enrollment: r.enrollment });
const fromKey = (r: EnrollKeyResultDto): EnrollmentView => ({ title: "Einrichtungsschlüssel", subtitle: r.organization.name, multi: true, maxAgents: r.maxAgents, enrollment: r.enrollment });

/** Text der E-Mail an den Kunden – der Mitarbeiter sendet sie aus seinem eigenen Postfach. */
function mailto(view: EnrollmentView): string {
  const e = view.enrollment;
  const body = [
    "Guten Tag,",
    "",
    "für die Überwachung Ihrer Systeme installieren Sie bitte unseren Monitoring-Agenten:",
    "",
    `1. Datei herunterladen: ${e.download?.url ?? ""}`,
    "2. Datei per Doppelklick starten und die Rückfrage von Windows (Administratorrechte) bestätigen.",
    "3. Fertig – ein Fenster bestätigt die Einrichtung. Die Datei können Sie danach löschen.",
    "",
    view.multi ? "Die Datei können Sie auf mehreren Rechnern verwenden." : "Die Datei gilt für genau einen Rechner.",
    `Der Link gilt bis ${formatDateTime(e.expiresAt)}.`,
    "Der Agent baut nur ausgehende, verschlüsselte Verbindungen (HTTPS, Port 443) zu unserem ServiceDesk auf.",
    "",
    "Viele Grüße",
  ].join("\n");
  return `mailto:?subject=${encodeURIComponent("Installation des Monitoring-Agenten")}&body=${encodeURIComponent(body)}`;
}

function CommandLine({ label, command }: { label: string; command: string }) {
  return (
    <div>
      <p className="text-[12px] text-ink-3">{label}</p>
      <div className="flex items-start gap-2">
        <code className="block min-w-0 flex-1 rounded-md bg-surface-2 px-2.5 py-1.5 font-mono text-[12px] break-all">{command}</code>
        <Button size="icon-sm" variant="ghost" aria-label={`${label} kopieren`} onClick={() => void copy(command, "Befehl")}>
          <Copy />
        </Button>
      </div>
    </div>
  );
}

function EnrollmentDialog({ view, onClose }: { view: EnrollmentView | null; onClose: () => void }) {
  const e = view?.enrollment;
  const what = view?.multi ? "Schlüssel" : "Code";
  return (
    <Dialog open={Boolean(view)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent title={view?.title ?? "Einrichtung"} description={view?.subtitle} wide>
        {view && e ? (
          <div className="space-y-4">
            <div role="status" className="rounded-md border border-warn/40 bg-warn-soft px-3 py-2 text-[12px] text-warn">
              {view.multi
                ? `Der Schlüssel wird nur jetzt angezeigt. Er gilt bis ${formatDateTime(e.expiresAt)} für bis zu ${view.maxAgents} Rechner dieses Kunden und lässt sich jederzeit widerrufen.`
                : `Der Code wird nur jetzt angezeigt. Er gilt einmal und bis ${formatDateTime(e.expiresAt)}. Danach lässt sich jederzeit ein neuer erzeugen.`}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-mono text-[22px] font-semibold tracking-wider" data-testid="enrollment-code">
                {e.code}
              </span>
              <Button size="sm" onClick={() => void copy(e.code, what)}>
                <Copy /> Kopieren
              </Button>
            </div>
            {e.download ? (
              <section className="space-y-1.5" data-testid="enrollment-download">
                <h3 className="font-semibold">Windows: herunterladen und doppelklicken</h3>
                <p className="text-[12px] text-ink-2">
                  Die Datei trägt Server und {what} im Namen. Ein Doppelklick genügt: Windows fragt nach Administratorrechten, der Agent richtet sich als Dienst ein und bestätigt das in einem Fenster.
                  {view.multi ? " Jeder Rechner erscheint mit seinem Rechnernamen als eigener Agent." : ""} Die Datei bitte nicht umbenennen.
                </p>
                <code className="block rounded-md bg-surface-2 px-2.5 py-1.5 font-mono text-[12px] break-all">{e.download.url}</code>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => void copy(e.download!.url, "Link")}>
                    <Copy /> Link kopieren
                  </Button>
                  <a className={buttonVariants({ size: "sm" })} href={mailto(view)}>
                    <Mail /> E-Mail an den Kunden vorbereiten
                  </a>
                  <a className={buttonVariants({ size: "sm" })} href={e.download.url} download={e.download.fileName}>
                    <Download /> Datei herunterladen
                  </a>
                </div>
                <p className="text-[12px] text-ink-3">Die Datei ist nicht code-signiert: Windows SmartScreen kann beim ersten Start warnen („Weitere Informationen“ → „Trotzdem ausführen“).</p>
              </section>
            ) : null}
            <section className="space-y-1.5">
              <h3 className="font-semibold">{e.download ? "Oder per Befehl" : "Installation beim Kunden"}</h3>
              <p className="text-[12px] text-ink-2">Als Administrator ausführen. Der Agent baut nur ausgehende HTTPS-Verbindungen zu {e.server} auf.</p>
              <CommandLine label="Windows (PowerShell als Administrator, im Ordner der Datei)" command={e.commands.windows} />
              <CommandLine label="Linux (als root, systemd)" command={e.commands.linux} />
            </section>
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="primary" onClick={onClose}>
            Fertig
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ───────────────────────────── Einrichtungsschlüssel je Kunde ─────────────────────────────

function EnrollKeyDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (result: EnrollKeyResultDto) => void }) {
  const meta = useMeta();
  const create = useCreateEnrollKey();
  const [organizationId, setOrganizationId] = React.useState("");
  const [validDays, setValidDays] = React.useState("14");
  const [maxAgents, setMaxAgents] = React.useState("25");
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Schlüssel für einen Kunden" description="Mit einem Schlüssel richten sich mehrere Rechner des Kunden selbst ein – je Rechner entsteht ein Agent mit dem Rechnernamen.">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate({ organizationId, validDays: Number(validDays), maxAgents: Number(maxAgents) }, { onSuccess: onCreated });
          }}
        >
          <Field label="Kunde">
            <NativeSelect value={organizationId} onChange={(e) => setOrganizationId(e.target.value)} required>
              <option value="">Bitte wählen …</option>
              {meta.data?.organizations.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Gültig (Tage)">
              <Input type="number" min={1} max={90} value={validDays} onChange={(e) => setValidDays(e.target.value)} required />
            </Field>
            <Field label="Höchstens Rechner">
              <Input type="number" min={1} max={500} value={maxAgents} onChange={(e) => setMaxAgents(e.target.value)} required />
            </Field>
          </div>
          <ErrorNote error={create.error} />
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              Abbrechen
            </Button>
            <Button type="submit" variant="primary" disabled={create.isPending || !organizationId}>
              Schlüssel erzeugen
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EnrollKeyPanel({ data, onCreated }: { data: MonitoringAdminDto; onCreated: (result: EnrollKeyResultDto) => void }) {
  const confirm = useConfirm();
  const revoke = useRevokeEnrollKey();
  const [open, setOpen] = React.useState(false);
  return (
    <Panel
      title="Installation per Download-Link"
      description="Schlüssel für einen Kunden erzeugen, Link schicken, der Kunde doppelklickt – auch auf mehreren Rechnern. Jeder Rechner erscheint unten als eigener Agent."
      action={
        <Button variant="primary" size="sm" onClick={() => setOpen(true)} data-testid="enroll-key-create">
          <KeyRound /> Schlüssel für Kunden
        </Button>
      }
    >
      {data.enrollKeys.length ? (
        <ul data-testid="enroll-keys">
          {data.enrollKeys.map((k) => (
            <li key={k.id} className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-2 last:border-b-0", !k.usable && "text-ink-3")}>
              <span className="font-medium">{k.organization.name}</span>
              <span className="font-mono text-[12px]">…{k.hint}</span>
              <span className="tnum text-[12px]">
                {k.useCount} von {k.maxAgents} Rechnern
              </span>
              <span className="text-[12px]">
                {k.revokedAt ? `widerrufen ${formatRelative(k.revokedAt)}` : k.usable ? `gültig bis ${formatDateTime(k.expiresAt)}` : k.useCount >= k.maxAgents ? "ausgeschöpft" : `abgelaufen ${formatRelative(k.expiresAt)}`}
              </span>
              <span className="text-[12px] text-ink-3">
                erzeugt {formatRelative(k.createdAt)}
                {k.createdByName ? ` von ${k.createdByName}` : ""}
              </span>
              {k.usable ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="ml-auto"
                  onClick={async () => {
                    const ok = await confirm({
                      title: "Schlüssel widerrufen?",
                      description: "Mit diesem Schlüssel und dem zugehörigen Download-Link richtet sich danach kein Rechner mehr ein. Bereits eingerichtete Agenten laufen weiter.",
                      confirmLabel: "Widerrufen",
                      danger: true,
                    });
                    if (ok) revoke.mutate(k.id, { onError: showError });
                  }}
                >
                  Widerrufen
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-4 py-3 text-ink-3">Noch keine Schlüssel. Ein Schlüssel wird nur beim Erzeugen angezeigt – hier steht danach, wie viele Rechner ihn genutzt haben.</p>
      )}
      <EnrollKeyDialog
        key={String(open)}
        open={open}
        onClose={() => setOpen(false)}
        onCreated={(result) => {
          setOpen(false);
          onCreated(result);
        }}
      />
    </Panel>
  );
}

function AgentDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (result: EnrollmentDto) => void }) {
  const meta = useMeta();
  const create = useCreateAgent();
  const [organizationId, setOrganizationId] = React.useState("");
  const [name, setName] = React.useState("");
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Agent anlegen" description="Ein Agent läuft auf einem Rechner im Netz des Kunden und führt dort die Prüfungen aus.">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate(
              { organizationId, name },
              {
                onSuccess: (result) => {
                  setName("");
                  onCreated(result);
                },
              },
            );
          }}
        >
          <Field label="Kunde">
            <NativeSelect value={organizationId} onChange={(e) => setOrganizationId(e.target.value)} required>
              <option value="">Bitte wählen …</option>
              {meta.data?.organizations.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field label="Name" hint="z. B. „SAP-Server“ oder „Terminalserver Hamburg“">
            <Input value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} />
          </Field>
          <ErrorNote error={create.error} />
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              Abbrechen
            </Button>
            <Button type="submit" variant="primary" disabled={create.isPending || !organizationId}>
              Agent anlegen
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ───────────────────────────── Prüfungen ─────────────────────────────

const INTERVALS = [30, 60, 120, 300, 600, 900, 1800, 3600];
const intervalLabel = (s: number) => (s < 60 ? `${s} Sekunden` : s === 60 ? "1 Minute" : s < 3600 ? `${s / 60} Minuten` : "1 Stunde");

type ParamField = { key: string; label: string; type: "text" | "number"; hint?: string; placeholder?: string; optional?: boolean };

const PARAM_FIELDS: Record<MonitorCheckType, ParamField[]> = {
  TCP: [
    { key: "host", label: "Rechner oder IP-Adresse", type: "text", placeholder: "sql01.kunde.local" },
    { key: "port", label: "Port", type: "number", placeholder: "1433", hint: "z. B. SQL Server 1433, HANA 30015, SAP-B1-Lizenzserver 30000" },
    { key: "timeoutMs", label: "Zeitgrenze (ms)", type: "number", placeholder: "5000", optional: true },
  ],
  HTTP: [
    { key: "url", label: "Adresse", type: "text", placeholder: "https://b1server:50000/b1s/v1/", hint: "Interne Adressen sind möglich – der Agent ruft sie beim Kunden auf." },
    { key: "expectStatus", label: "Erwarteter Statuscode", type: "number", placeholder: "200", optional: true },
    { key: "contains", label: "Suchtext in der Antwort", type: "text", optional: true },
    { key: "certWarnDays", label: "Warnen, wenn das Zertifikat abläuft in weniger als (Tagen)", type: "number", placeholder: "14", optional: true },
    { key: "timeoutMs", label: "Zeitgrenze (ms)", type: "number", placeholder: "10000", optional: true },
  ],
  WINDOWS_SERVICE: [{ key: "name", label: "Dienstname", type: "text", placeholder: "MSSQLSERVER", hint: "Der Dienstname aus den Eigenschaften des Dienstes, nicht der Anzeigename." }],
  PING: [
    { key: "host", label: "Rechner oder IP-Adresse", type: "text", placeholder: "192.168.1.10" },
    { key: "timeoutMs", label: "Zeitgrenze (ms)", type: "number", placeholder: "3000", optional: true },
  ],
  DISK: [
    { key: "path", label: "Laufwerk oder Verzeichnis", type: "text", placeholder: "C:\\ oder /var" },
    { key: "minFreePercent", label: "Mindestens frei (%)", type: "number", placeholder: "10", optional: true },
  ],
};

function CheckDialog({ state, onClose }: { state: { agent: MonitorAdminAgentDto; check?: MonitorAdminCheckDto } | null; onClose: () => void }) {
  const create = useCreateCheck();
  const update = useUpdateCheck();
  const check = state?.check;
  const [type, setType] = React.useState<MonitorCheckType>(check?.type ?? "TCP");
  const [name, setName] = React.useState(check?.name ?? "");
  const [interval, setInterval] = React.useState(check?.intervalSeconds ?? 60);
  const [threshold, setThreshold] = React.useState(check?.failureThreshold != null ? String(check.failureThreshold) : "");
  const [enabled, setEnabled] = React.useState(check?.enabled ?? true);
  const [params, setParams] = React.useState<Record<string, string>>(() => Object.fromEntries(Object.entries(check?.params ?? {}).map(([k, v]) => [k, v == null ? "" : String(v)])));
  const mutation = check ? update : create;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const typed: Record<string, unknown> = {};
    for (const field of PARAM_FIELDS[type]) {
      const raw = params[field.key]?.trim() ?? "";
      if (!raw && field.optional) continue;
      typed[field.key] = field.type === "number" ? Number(raw) : raw;
    }
    const body = { name, type, params: typed, intervalSeconds: interval, failureThreshold: threshold ? Number(threshold) : null, enabled };
    const onSuccess = () => {
      toast.success(check ? "Prüfung gespeichert" : "Prüfung angelegt");
      onClose();
    };
    if (check) update.mutate({ id: check.id, ...body }, { onSuccess });
    else create.mutate({ agentId: state!.agent.id, ...body }, { onSuccess });
  };

  return (
    <Dialog open={Boolean(state)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={check ? "Prüfung bearbeiten" : "Prüfung anlegen"} description={state ? `Agent „${state.agent.name}“ – ${state.agent.organization.name}` : undefined} wide>
        <form className="space-y-3" onSubmit={submit}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Name">
              <Input value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} placeholder="SAP B1 Service Layer" autoFocus={!check} />
            </Field>
            <Field label="Prüfart">
              <NativeSelect value={type} onChange={(e) => setType(e.target.value as MonitorCheckType)} aria-label="Prüfart">
                {(Object.keys(CHECK_TYPE_LABEL) as MonitorCheckType[]).map((t) => (
                  <option key={t} value={t}>
                    {CHECK_TYPE_LABEL[t]}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          </div>
          <fieldset className="grid gap-3 rounded-md border border-line p-3 sm:grid-cols-2">
            <legend className="px-1 text-[12px] text-ink-3">Parameter: {CHECK_TYPE_LABEL[type]}</legend>
            {PARAM_FIELDS[type].map((field) => (
              <Field key={`${type}-${field.key}`} label={`${field.label}${field.optional ? " (optional)" : ""}`} hint={field.hint} className={field.key === "url" ? "sm:col-span-2" : undefined}>
                <Input
                  type={field.type}
                  value={params[field.key] ?? ""}
                  onChange={(e) => setParams((p) => ({ ...p, [field.key]: e.target.value }))}
                  placeholder={field.placeholder}
                  required={!field.optional}
                  spellCheck={false}
                />
              </Field>
            ))}
            {type === "WINDOWS_SERVICE" ? <p className="text-[12px] text-ink-3 sm:col-span-2">Nur für Agenten unter Windows; unter Linux meldet die Prüfung „unbekannt“.</p> : null}
          </fieldset>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Intervall">
              <NativeSelect value={interval} onChange={(e) => setInterval(Number(e.target.value))}>
                {INTERVALS.map((s) => (
                  <option key={s} value={s}>
                    {intervalLabel(s)}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label="Fehlschläge bis „Störung“" hint="Leer = Vorgabe">
              <Input type="number" min={1} max={20} value={threshold} onChange={(e) => setThreshold(e.target.value)} />
            </Field>
            <label className="flex items-center gap-2 self-center pt-4">
              <Checkbox checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Eingeschaltet
            </label>
          </div>
          <ErrorNote error={mutation.error} />
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              Abbrechen
            </Button>
            <Button type="submit" variant="primary" disabled={mutation.isPending}>
              {check ? "Prüfung speichern" : "Prüfung anlegen"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ───────────────────────────── Agenten ─────────────────────────────

function agentStatus(a: MonitorAdminAgentDto): { label: string; className: string } {
  if (!a.isActive) return { label: "gesperrt", className: "text-ink-3" };
  if (!a.enrolledAt) return { label: a.enrollmentPending ? "wartet auf Einrichtung" : "nicht eingerichtet", className: "text-warn" };
  if (a.offlineSince) return { label: `offline seit ${formatRelative(a.offlineSince)}`, className: "font-medium text-danger" };
  return { label: a.lastSeenAt ? `online, zuletzt ${formatRelative(a.lastSeenAt)}` : "online", className: "text-ok" };
}

function AgentCard({ agent, onEnrollment, onCheck }: { agent: MonitorAdminAgentDto; onEnrollment: (r: EnrollmentDto) => void; onCheck: (s: { agent: MonitorAdminAgentDto; check?: MonitorAdminCheckDto }) => void }) {
  const confirm = useConfirm();
  const update = useUpdateAgent();
  const remove = useDeleteAgent();
  const renew = useRenewEnrollment();
  const updateCheck = useUpdateCheck();
  const deleteCheck = useDeleteCheck();
  const status = agentStatus(agent);
  const [renaming, setRenaming] = React.useState<string | null>(null);

  return (
    <li className="border-b border-line last:border-b-0" data-testid="admin-agent">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2 px-4 py-3">
        <Server className="mt-0.5 size-4 shrink-0 text-ink-3" aria-hidden />
        <div className="min-w-0 flex-1">
          {renaming !== null ? (
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                update.mutate({ id: agent.id, name: renaming }, { onSuccess: () => setRenaming(null), onError: showError });
              }}
            >
              <Input value={renaming} onChange={(e) => setRenaming(e.target.value)} minLength={2} maxLength={120} className="max-w-xs" autoFocus aria-label="Name des Agenten" />
              <Button type="submit" size="sm" variant="primary">
                Speichern
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setRenaming(null)}>
                Abbrechen
              </Button>
            </form>
          ) : (
            <p className="font-semibold">
              {agent.name} <span className="font-normal text-ink-3">· {agent.organization.name}</span>
            </p>
          )}
          <p className={cn("text-[12px]", status.className)}>{status.label}</p>
          <p className="text-[12px] text-ink-3">
            {[agent.hostname, agent.os, agent.version ? `Version ${agent.version}${agent.updateAvailable ? " (Aktualisierung steht aus)" : ""}` : null, agent.lastIp ? `IP ${agent.lastIp}` : null].filter(Boolean).join(" · ") || "Noch keine Angaben vom Agenten"}
            {agent.enrollmentPending && agent.enrollmentExpiresAt ? ` · Einrichtungscode gültig bis ${formatDateTime(agent.enrollmentExpiresAt)}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-1">
          <Button size="sm" onClick={() => onCheck({ agent })}>
            <Plus /> Prüfung
          </Button>
          <Button size="icon-sm" variant="ghost" aria-label={`${agent.name} umbenennen`} onClick={() => setRenaming(agent.name)}>
            <Pencil />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`Neuer Einrichtungscode für ${agent.name}`}
            title="Neuer Einrichtungscode (z. B. für eine Neuinstallation)"
            disabled={!agent.isActive || renew.isPending}
            onClick={async () => {
              if (agent.enrolledAt) {
                const ok = await confirm({ title: "Neuen Einrichtungscode erzeugen?", description: "Der bisherige Schlüssel gilt, bis der neue Code bei einer Installation eingelöst wird. Danach ist nur noch der neue Schlüssel gültig.", confirmLabel: "Code erzeugen" });
                if (!ok) return;
              }
              renew.mutate(agent.id, { onSuccess: onEnrollment, onError: showError });
            }}
          >
            <KeyRound />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={agent.isActive ? `${agent.name} sperren` : `${agent.name} entsperren`}
            title={agent.isActive ? "Sperren: Schlüssel wird abgelehnt, Prüfungen ruhen" : "Entsperren"}
            onClick={async () => {
              if (agent.isActive) {
                const ok = await confirm({ title: `Agent „${agent.name}“ sperren?`, description: "Der Agent wird abgewiesen, seine Prüfungen ruhen. Entsperren ist jederzeit möglich.", confirmLabel: "Sperren", danger: true });
                if (!ok) return;
              }
              update.mutate({ id: agent.id, isActive: !agent.isActive }, { onSuccess: () => toast.success(agent.isActive ? "Agent gesperrt" : "Agent entsperrt"), onError: showError });
            }}
          >
            {agent.isActive ? <Lock /> : <LockOpen />}
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`${agent.name} entfernen`}
            onClick={async () => {
              const ok = await confirm({ title: `Agent „${agent.name}“ entfernen?`, description: "Der Agent und seine Prüfungen samt Verlauf werden gelöscht; sein Schlüssel ist sofort ungültig. Tickets bleiben erhalten.", confirmLabel: "Entfernen", danger: true });
              if (ok) remove.mutate(agent.id, { onSuccess: () => toast.success("Agent entfernt"), onError: showError });
            }}
          >
            <Trash2 />
          </Button>
        </div>
      </div>
      {agent.checks.length ? (
        <table className="mb-2 w-full min-w-[720px] table-fixed border-collapse text-left">
          <thead>
            <tr className="h-7 border-y border-line bg-surface-2/50 text-[12px] text-ink-3">
              <th className="w-[26%] pl-11 font-medium">Prüfung</th>
              <th className="font-medium">Ziel</th>
              <th className="w-24 font-medium">Intervall</th>
              <th className="w-28 font-medium">Zustand</th>
              <th className="w-24 font-medium">Aktiv</th>
              <th className="w-20" />
            </tr>
          </thead>
          <tbody>
            {agent.checks.map((c) => (
              <tr key={c.id} className="h-9 border-b border-line last:border-b-0" data-testid="admin-check">
                <td className="truncate pl-11 font-medium" title={c.name}>
                  {c.name}
                </td>
                <td className="truncate pr-3 text-[12px] text-ink-2" title={c.target}>
                  {CHECK_TYPE_LABEL[c.type]} · {c.target}
                </td>
                <td className="text-[12px] text-ink-2">{intervalLabel(c.intervalSeconds)}</td>
                <td className="text-[12px]">
                  <MonitorStateBadge state={c.state} />
                </td>
                <td>
                  <label className="flex items-center gap-1.5 text-[12px]">
                    <Checkbox checked={c.enabled} onChange={(e) => updateCheck.mutate({ id: c.id, enabled: e.target.checked }, { onError: showError })} aria-label={`${c.name} eingeschaltet`} />
                    {c.enabled ? "an" : "aus"}
                  </label>
                </td>
                <td className="pr-2 text-right whitespace-nowrap">
                  <Button size="icon-sm" variant="ghost" aria-label={`${c.name} bearbeiten`} onClick={() => onCheck({ agent, check: c })}>
                    <Pencil />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`${c.name} löschen`}
                    onClick={async () => {
                      const ok = await confirm({ title: `Prüfung „${c.name}“ löschen?`, description: "Verlauf und Tagesverfügbarkeit dieser Prüfung werden gelöscht. Tickets bleiben erhalten.", confirmLabel: "Löschen", danger: true });
                      if (ok) deleteCheck.mutate(c.id, { onSuccess: () => toast.success("Prüfung gelöscht"), onError: showError });
                    }}
                  >
                    <Trash2 />
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="px-4 pb-3 pl-11 text-[12px] text-ink-3">Noch keine Prüfungen.</p>
      )}
    </li>
  );
}

// ───────────────────────────── Wartungsfenster ─────────────────────────────

function MaintenanceDialog({ open, onClose, data }: { open: boolean; onClose: () => void; data: MonitoringAdminDto }) {
  const meta = useMeta();
  const create = useCreateMaintenance();
  const [organizationId, setOrganizationId] = React.useState("");
  const [checkId, setCheckId] = React.useState("");
  const [startsAt, setStartsAt] = React.useState(() => toLocalInputValue(new Date()));
  const [endsAt, setEndsAt] = React.useState(() => toLocalInputValue(new Date(Date.now() + 2 * 3_600_000)));
  const [reason, setReason] = React.useState("");
  const checks = data.agents.filter((a) => a.organization.id === organizationId).flatMap((a) => a.checks);
  const orgsWithAgents = new Set(data.agents.map((a) => a.organization.id));
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Wartungsfenster anlegen" description="Während des Fensters wird der Zustand weiter erfasst, aber kein Ticket und keine Benachrichtigung erzeugt.">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate(
              { organizationId, checkId: checkId || null, startsAt: fromLocalInputValue(startsAt) ?? "", endsAt: fromLocalInputValue(endsAt) ?? "", reason: reason || null },
              {
                onSuccess: () => {
                  toast.success("Wartungsfenster angelegt");
                  onClose();
                },
              },
            );
          }}
        >
          <Field label="Kunde">
            <NativeSelect value={organizationId} onChange={(e) => (setOrganizationId(e.target.value), setCheckId(""))} required>
              <option value="">Bitte wählen …</option>
              {meta.data?.organizations
                .filter((o) => orgsWithAgents.has(o.id))
                .map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
            </NativeSelect>
          </Field>
          <Field label="Gilt für">
            <NativeSelect value={checkId} onChange={(e) => setCheckId(e.target.value)} disabled={!organizationId}>
              <option value="">Alle Prüfungen und Agenten des Kunden</option>
              {checks.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Beginn">
              <Input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} required />
            </Field>
            <Field label="Ende">
              <Input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} required />
            </Field>
          </div>
          <Field label="Anlass (optional)">
            <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Windows-Updates" />
          </Field>
          <ErrorNote error={create.error} />
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              Abbrechen
            </Button>
            <Button type="submit" variant="primary" disabled={create.isPending || !organizationId}>
              Wartungsfenster anlegen
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function MaintenancePanel({ data }: { data: MonitoringAdminDto }) {
  const [open, setOpen] = React.useState(false);
  const remove = useDeleteMaintenance();
  const confirm = useConfirm();
  return (
    <Panel
      title="Wartungsfenster"
      description="Geplante Arbeiten beim Kunden: keine Tickets und Benachrichtigungen. Dauert eine Störung über das Ende hinaus an, folgen beide."
      action={
        <Button size="sm" onClick={() => setOpen(true)} disabled={data.agents.length === 0}>
          <Plus /> Wartungsfenster
        </Button>
      }
    >
      {data.maintenance.length ? (
        <ul>
          {data.maintenance.map((m) => (
            <li key={m.id} className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-2 last:border-b-0", m.ended && "text-ink-3")}>
              <span className="font-medium">{m.organization.name}</span>
              <span className="text-[12px] text-ink-2">{m.check ? `Prüfung „${m.check.name}“` : "alle Prüfungen"}</span>
              <span className="tnum text-[12px]">
                {formatDateTime(m.startsAt)} – {formatDateTime(m.endsAt)}
              </span>
              {m.active ? <span className="rounded bg-warn-soft px-1.5 text-[11px] font-medium text-warn">läuft</span> : m.ended ? <span className="text-[11px]">beendet</span> : <span className="text-[11px] text-ink-3">geplant</span>}
              {m.reason ? <span className="text-[12px] text-ink-3">{m.reason}</span> : null}
              <Button
                size="icon-sm"
                variant="ghost"
                className="ml-auto"
                aria-label="Wartungsfenster löschen"
                onClick={async () => {
                  const ok = await confirm({ title: "Wartungsfenster löschen?", confirmLabel: "Löschen", danger: true });
                  if (ok) remove.mutate(m.id, { onError: showError });
                }}
              >
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-4 py-3 text-ink-3">Keine aktuellen oder geplanten Wartungsfenster.</p>
      )}
      <MaintenanceDialog key={String(open)} open={open} onClose={() => setOpen(false)} data={data} />
    </Panel>
  );
}

// ───────────────────────────── Tab ─────────────────────────────

export function MonitoringTab() {
  const admin = useMonitoringAdmin();
  const [agentOpen, setAgentOpen] = React.useState(false);
  const [enrollment, setEnrollmentView] = React.useState<EnrollmentView | null>(null);
  const setEnrollment = (r: EnrollmentDto) => setEnrollmentView(fromAgent(r));
  const [checkDialog, setCheckDialog] = React.useState<{ agent: MonitorAdminAgentDto; check?: MonitorAdminCheckDto } | null>(null);
  const data = admin.data;
  if (!data) return admin.error ? <ErrorNote error={admin.error} /> : <Skeleton className="h-40" />;

  return (
    <div className="space-y-5">
      <EnrollKeyPanel data={data} onCreated={(r) => setEnrollmentView(fromKey(r))} />
      <Panel
        title="Agenten und Prüfungen"
        description="Ein Agent im Kundennetz prüft Ports, Webanwendungen, Windows-Dienste, Erreichbarkeit und Plattenplatz – nur diese fest eingebauten Prüfarten, keine Befehle."
        action={
          <Button variant="primary" size="sm" onClick={() => setAgentOpen(true)}>
            <Plus /> Einzelnen Agenten anlegen
          </Button>
        }
      >
        {data.agents.length ? (
          <ul>
            {data.agents.map((a) => (
              <AgentCard key={a.id} agent={a} onEnrollment={setEnrollment} onCheck={setCheckDialog} />
            ))}
          </ul>
        ) : (
          <p className="px-4 py-6 text-center text-ink-3">Noch keine Agenten. Erzeugen Sie oben einen Schlüssel für einen Kunden und schicken Sie ihm den Download-Link – oder legen Sie einen einzelnen Agenten mit Einrichtungscode an.</p>
        )}
      </Panel>

      <MaintenancePanel data={data} />
      <SettingsPanel key={`${data.settings.ticketPriority}-${data.settings.failureThreshold}-${data.settings.agentAutoUpdate}`} data={data} />

      <Panel title="Agent-Datei" description="Woher die Agent-Datei kommt und was der Kunde freigeben muss.">
        <div className="space-y-2 px-4 py-3 text-[13px] text-ink-2">
          {data.release ? (
            <p data-testid="agent-release">
              Dieser ServiceDesk liefert Version <span className={code}>{data.release.version}</span> selbst aus:{" "}
              {data.release.windowsUrl ? (
                <a className="underline" href={data.release.windowsUrl} download>
                  {data.binaries.windows}
                </a>
              ) : null}
              {data.release.windowsUrl && data.release.linuxUrl ? " (Windows, 64 Bit), " : null}
              {data.release.linuxUrl ? (
                <a className="underline" href={data.release.linuxUrl} download>
                  {data.binaries.linux}
                </a>
              ) : null}
              {data.release.linuxUrl ? " (Linux amd64; für ARM-Server xperteer-agent-linux-arm64 unter derselben Adresse)." : null} Die Dateien entstehen beim Ausrollen aus dem Verzeichnis <span className={code}>agent/</span>; eingerichtete Agenten ab Version 1.3.0
              aktualisieren sich daraus selbst.
            </p>
          ) : (
            <p>
              Dieser ServiceDesk liefert keine Agent-Dateien aus (Entwicklungsumgebung). Bauen Sie <span className={code}>{data.binaries.windows}</span> und <span className={code}>{data.binaries.linux}</span> mit <span className={code}>agent/build.sh</span>; Einzelheiten:
              docs/MONITORING.md.
            </p>
          )}
          <p>
            Firewall beim Kunden: nur ausgehend HTTPS (Port 443) zu <span className={code}>{data.server}</span>. Kein eingehender Port, kein VPN. Der Agent führt nur die hier gepflegten Prüfarten aus und sendet nur Ergebnisse (OK/Fehler, Antwortzeit, kurze Meldung). Einzelheiten:
            docs/MONITORING.md.
          </p>
        </div>
      </Panel>

      <AgentDialog
        key={agentOpen ? "open" : "closed"}
        open={agentOpen}
        onClose={() => setAgentOpen(false)}
        onCreated={(result) => {
          setAgentOpen(false);
          setEnrollment(result);
        }}
      />
      <EnrollmentDialog view={enrollment} onClose={() => setEnrollmentView(null)} />
      <CheckDialog key={checkDialog ? `${checkDialog.agent.id}-${checkDialog.check?.id ?? "neu"}` : "zu"} state={checkDialog} onClose={() => setCheckDialog(null)} />
    </div>
  );
}
