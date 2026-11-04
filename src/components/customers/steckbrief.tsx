"use client";

import { TeamViewerId } from "@/components/common/teamviewer-id";
import { AlertTriangle, ChevronDown, HardDrive, KeyRound, Pencil, Plus, RefreshCw, Server, Trash2 } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Input, Label } from "@/components/ui/input";
import { ErrorNote } from "@/components/ui/misc";
import { useOrganizationDiagnosis, useRequestDiagnosis, type DiagnosisAgentDto } from "@/lib/client/monitoring";
import { showError, useCan } from "@/lib/client/queries";
import { logVaultLinkOpen, useDeleteVaultLink, useSaveVaultLink, useVaultLinks } from "@/lib/client/vault";
import { formatDateTime, formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import { isKeeperUrl } from "@/modules/vault/schemas";

/**
 * Kundensteckbrief: Zugangsdaten (Verweise auf Keeper) und Systemdiagnose der Monitoring-Agenten – im Ticket kompakt,
 * auf der Kundenseite mit Pflege der Verweise.
 */

// ───────────────────────────── Keeper ─────────────────────────────

/** Knöpfe „Zugangsdaten“ – öffnen den Eintrag im Keeper-Tresor des Mitarbeiters; das Öffnen wird protokolliert. */
export function VaultLinkButtons({ organizationId, ticketId }: { organizationId: string; ticketId?: string }) {
  const links = useVaultLinks(organizationId);
  const items = links.data?.links ?? [];
  if (items.length === 0) return null;
  return (
    <div>
      <p className="mb-1 text-[12px] text-ink-3">Zugangsdaten in Keeper</p>
      <ul className="flex flex-wrap gap-1.5" aria-label="Zugangsdaten in Keeper">
        {items.map((l) => (
          <li key={l.id}>
            <a
              href={l.url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => logVaultLinkOpen(organizationId, l.id, ticketId)}
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-line bg-surface px-2 text-[12px] font-medium hover:border-accent hover:text-accent pointer-coarse:h-9"
              title="Öffnet den Eintrag in Ihrem Keeper-Tresor"
            >
              <KeyRound className="size-3.5 text-ink-3" aria-hidden /> {l.label}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

function VaultLinkForm({ organizationId, initial, onDone }: { organizationId: string; initial?: { id: string; label: string; url: string }; onDone: () => void }) {
  const save = useSaveVaultLink(organizationId);
  const [label, setLabel] = React.useState(initial?.label ?? "");
  const [url, setUrl] = React.useState(initial?.url ?? "");
  const id = React.useId();
  const urlInvalid = url.trim() !== "" && !isKeeperUrl(url.trim());
  return (
    <form
      className="space-y-2 rounded-lg border border-line bg-canvas p-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(
          { id: initial?.id, label: label.trim(), url: url.trim() },
          {
            onSuccess: () => {
              toast.success(initial ? "Verweis gespeichert" : "Verweis angelegt");
              onDone();
            },
          },
        );
      }}
    >
      <div className="grid gap-2 sm:grid-cols-[12rem_minmax(0,1fr)]">
        <div>
          <Label htmlFor={`${id}-label`}>Bezeichnung</Label>
          <Input id={`${id}-label`} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} placeholder="z. B. SAP B1 Server" required />
        </div>
        <div>
          <Label htmlFor={`${id}-url`}>Link aus Keeper</Label>
          <Input id={`${id}-url`} value={url} onChange={(e) => setUrl(e.target.value)} maxLength={2000} placeholder="https://keepersecurity.eu/vault/#…" required aria-invalid={urlInvalid} />
        </div>
      </div>
      <p className={cn("text-[12px]", urlInvalid ? "text-danger" : "text-ink-3")}>
        {urlInvalid ? "Nur Links zu Keeper (https://keepersecurity.com/… bzw. keepersecurity.eu) sind erlaubt." : "In Keeper den Eintrag oder freigegebenen Ordner öffnen und den Link kopieren. Hier nie ein Passwort eintragen."}
      </p>
      <ErrorNote error={save.error} />
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onDone}>
          Abbrechen
        </Button>
        <Button size="sm" type="submit" variant="primary" disabled={save.isPending || urlInvalid || !label.trim() || !url.trim()}>
          {initial ? "Speichern" : "Verweis anlegen"}
        </Button>
      </div>
    </form>
  );
}

/** Kundenseite: Verweise anzeigen und (mit customer.write) pflegen. */
export function VaultLinksManager({ organizationId }: { organizationId: string }) {
  const links = useVaultLinks(organizationId);
  const canWrite = useCan("customer.write");
  const remove = useDeleteVaultLink(organizationId);
  const confirm = useConfirm();
  const [editing, setEditing] = React.useState<string | "new" | null>(null);
  const items = links.data?.links ?? [];
  return (
    <div className="space-y-2 px-4 py-3">
      {items.length === 0 && editing !== "new" ? <p className="text-ink-3">Noch keine Verweise. Zugangsdaten bleiben in Keeper – hier steht nur der Link dorthin.</p> : null}
      <ul className="space-y-1.5" aria-label="Verweise auf Keeper">
        {items.map((l) =>
          editing === l.id ? (
            <li key={l.id}>
              <VaultLinkForm organizationId={organizationId} initial={l} onDone={() => setEditing(null)} />
            </li>
          ) : (
            <li key={l.id} className="flex items-center gap-2">
              <a href={l.url} target="_blank" rel="noopener noreferrer" onClick={() => logVaultLinkOpen(organizationId, l.id)} className="flex min-w-0 flex-1 items-center gap-1.5 font-medium hover:text-accent">
                <KeyRound className="size-3.5 shrink-0 text-ink-3" aria-hidden /> <span className="truncate">{l.label}</span>
              </a>
              {canWrite ? (
                <>
                  <Button size="icon-sm" variant="ghost" aria-label={`${l.label} bearbeiten`} onClick={() => setEditing(l.id)}>
                    <Pencil />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`${l.label} entfernen`}
                    onClick={async () => {
                      if (await confirm({ title: `Verweis „${l.label}“ entfernen?`, description: "Nur der Link im ServiceDesk wird entfernt – der Eintrag in Keeper bleibt unverändert.", confirmLabel: "Entfernen", danger: true }))
                        remove.mutate(l.id, { onError: showError });
                    }}
                  >
                    <Trash2 />
                  </Button>
                </>
              ) : null}
            </li>
          ),
        )}
      </ul>
      {editing === "new" ? <VaultLinkForm organizationId={organizationId} onDone={() => setEditing(null)} /> : null}
      {canWrite && editing === null ? (
        <Button size="sm" variant="ghost" className="-ml-1.5" onClick={() => setEditing("new")}>
          <Plus /> Verweis auf Keeper
        </Button>
      ) : null}
    </div>
  );
}

// ───────────────────────────── Systemdiagnose ─────────────────────────────

const SERVICE_STATE_LABEL: Record<string, string> = { running: "läuft", stopped: "beendet", starting: "startet", stopping: "wird beendet", paused: "angehalten", other: "unbekannt" };

function gb(mb: number): string {
  return `${(mb / 1024).toLocaleString("de-DE", { maximumFractionDigits: mb >= 102_400 ? 0 : 1 })} GB`;
}

function uptime(seconds: number | undefined): string | null {
  if (!seconds) return null;
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  return days > 0 ? `${days} ${days === 1 ? "Tag" : "Tage"}, ${hours} Std.` : `${hours} Std.`;
}

function AgentDiagnosis({ agent, organizationId, compact }: { agent: DiagnosisAgentDto; organizationId: string; compact: boolean }) {
  const request = useRequestDiagnosis(organizationId);
  const canWrite = useCan("ticket.write");
  const [open, setOpen] = React.useState(!compact);
  const inv = agent.inventory;
  const sap = inv?.software.filter((s) => /sap|business one|hana|b1/i.test(`${s.name} ${s.publisher ?? ""}`)) ?? [];
  const otherSoftware = inv?.software.filter((s) => !sap.includes(s)) ?? [];
  return (
    <div className="rounded-lg border border-line bg-surface px-3 py-2.5" data-diagnosis-agent={agent.name}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Server className="size-4 text-ink-3" aria-hidden />
        <span className="font-medium">{inv?.hostname ?? agent.hostname ?? agent.name}</span>
        <span className={cn("inline-flex h-5 items-center rounded px-1.5 text-[11px] font-medium", agent.status === "online" ? "bg-ok-soft text-ok" : agent.status === "offline" ? "bg-danger-soft text-danger" : "bg-surface-2 text-ink-2")}>
          {agent.status === "online" ? "online" : agent.status === "offline" ? "offline" : "gesperrt"}
        </span>
        {canWrite && agent.status !== "disabled" ? (
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto"
            disabled={request.isPending || agent.pending}
            onClick={() => request.mutate(agent.id, { onSuccess: () => toast.success("Systemdiagnose angefordert – der Agent liefert sie in der Regel innerhalb einer Minute."), onError: showError })}
            title="Neue Systemdiagnose beim Agenten anfordern"
          >
            <RefreshCw className={cn(agent.pending && "animate-spin motion-reduce:animate-none")} /> {agent.pending ? "Wird aktualisiert …" : "Aktualisieren"}
          </Button>
        ) : null}
      </div>
      {inv ? (
        <>
          <p className="mt-0.5 text-[12px] text-ink-3">
            {[inv.os.name, inv.os.version, inv.os.build ? `Build ${inv.os.build}` : null].filter(Boolean).join(" ")}
            {uptime(inv.uptimeSeconds) ? ` · läuft seit ${uptime(inv.uptimeSeconds)}` : ""}
          </p>
          {agent.facts && (agent.facts.sapB1 || agent.facts.sqlServer || agent.facts.hana) ? (
            <p className="mt-1 flex flex-wrap gap-1.5 text-[12px]" data-testid="support-facts">
              {agent.facts.sapB1 ? <span className="rounded bg-accent-soft px-1.5 py-px font-medium text-accent">SAP Business One {agent.facts.sapB1.version ?? ""}</span> : null}
              {agent.facts.sqlServer ? <span className="rounded bg-surface-2 px-1.5 py-px font-medium text-ink-2">{agent.facts.sqlServer.name.replace(/^Microsoft /, "").replace(/\s*\(64-bit\)/i, "")} {agent.facts.sqlServer.version ?? ""}</span> : null}
              {agent.facts.hana ? <span className="rounded bg-surface-2 px-1.5 py-px font-medium text-ink-2">SAP HANA {agent.facts.hana.version ?? ""}</span> : null}
              {agent.facts.crystal ? <span className="rounded bg-surface-2 px-1.5 py-px text-ink-2">Crystal {agent.facts.crystal.version ?? ""}</span> : null}
            </p>
          ) : null}
          {inv.teamViewer ? <TeamViewerId id={inv.teamViewer.id} version={inv.teamViewer.version} className="mt-0.5" /> : null}
          <p className={cn("text-[12px]", agent.stale ? "text-warn" : "text-ink-3")}>
            Stand {agent.inventoryAt ? `${formatDateTime(agent.inventoryAt)} (${formatRelative(agent.inventoryAt)})` : "–"}
            {agent.stale ? " – veraltet" : ""}
          </p>

          {agent.findings.length ? (
            <ul className="mt-2 space-y-1" aria-label="Auffälligkeiten">
              {agent.findings.map((f) => (
                <li key={f.text} className="flex gap-1.5 text-[12px] text-warn">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden /> {f.text}
                </li>
              ))}
            </ul>
          ) : null}

          {sap.length ? (
            <ul className="mt-2 space-y-0.5" aria-label="SAP-Komponenten">
              {sap.slice(0, compact && !open ? 4 : undefined).map((s) => (
                <li key={`${s.name}-${s.version ?? ""}`} className="flex gap-2 text-[12px]">
                  <span className="min-w-0 flex-1 truncate">{s.name}</span>
                  {s.version ? <span className="tnum shrink-0 text-ink-2">{s.version}</span> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-[12px] text-ink-3">Keine SAP-Komponenten auf diesem Rechner gefunden.</p>
          )}

          {open ? (
            <div className="mt-2.5 space-y-2.5 border-t border-line pt-2.5">
              {inv.disks.length ? (
                <div>
                  <p className="mb-1 text-[12px] font-medium text-ink-2">Laufwerke</p>
                  <ul className="space-y-1">
                    {inv.disks.map((d) => {
                      const free = d.totalMb ? Math.round((d.freeMb / d.totalMb) * 100) : 0;
                      return (
                        <li key={d.mount} className="text-[12px]">
                          <span className="flex items-center gap-1.5">
                            <HardDrive className="size-3.5 text-ink-3" aria-hidden /> <span className="font-medium">{d.mount}</span>
                            <span className="ml-auto text-ink-2">
                              {gb(d.freeMb)} von {gb(d.totalMb)} frei ({free} %)
                            </span>
                          </span>
                          <span className="mt-0.5 block h-1.5 overflow-hidden rounded-full bg-surface-2" aria-hidden>
                            <span className={cn("block h-full rounded-full", free < 10 ? "bg-danger" : free < 20 ? "bg-warn" : "bg-accent")} style={{ width: `${100 - free}%` }} />
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null}
              {inv.memory ? (
                <p className="text-[12px] text-ink-2">
                  Arbeitsspeicher: {gb(inv.memory.freeMb)} von {gb(inv.memory.totalMb)} frei · {inv.cpuCount} Prozessorkerne
                </p>
              ) : null}
              {inv.services.length ? (
                <div>
                  <p className="mb-1 text-[12px] font-medium text-ink-2">Dienste</p>
                  <ul className="space-y-0.5">
                    {inv.services.map((s) => (
                      <li key={s.name} className="flex gap-2 text-[12px]">
                        <span className="min-w-0 flex-1 truncate" title={s.name}>
                          {s.displayName ?? s.name}
                        </span>
                        <span className={cn("shrink-0", s.state === "running" ? "text-ok" : s.startType === "auto" ? "text-danger" : "text-ink-3")}>{SERVICE_STATE_LABEL[s.state] ?? s.state}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {otherSoftware.length ? (
                <div>
                  <p className="mb-1 text-[12px] font-medium text-ink-2">Weitere Komponenten</p>
                  <ul className="space-y-0.5">
                    {otherSoftware.map((s) => (
                      <li key={`${s.name}-${s.version ?? ""}`} className="flex gap-2 text-[12px]">
                        <span className="min-w-0 flex-1 truncate">{s.name}</span>
                        {s.version ? <span className="tnum shrink-0 text-ink-2">{s.version}</span> : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {inv.notes?.length ? <p className="text-[12px] text-ink-3">{inv.notes.join(" ")}</p> : null}
              <p className="text-[11px] text-ink-3">Agent {agent.agentVersion ?? "–"} · zuletzt gemeldet {agent.lastSeenAt ? formatRelative(agent.lastSeenAt) : "–"}</p>
            </div>
          ) : null}
          {compact ? (
            <button type="button" className="mt-1.5 flex items-center gap-1 text-[12px] text-accent hover:underline" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
              <ChevronDown className={cn("size-3.5 transition-transform motion-reduce:transition-none", open && "rotate-180")} aria-hidden /> {open ? "Weniger" : "Laufwerke, Dienste, Details"}
            </button>
          ) : null}
        </>
      ) : (
        <p className="mt-1 text-[12px] text-ink-3">{agent.pending ? "Diagnose angefordert – der Agent liefert sie mit seinem nächsten Kontakt." : "Noch keine Systemdiagnose. Agenten ab Version 1.1 liefern sie automatisch."}</p>
      )}
    </div>
  );
}

/** Systemdiagnose aller eingerichteten Agenten eines Kunden; ohne Agenten nichts (bzw. ein Hinweis auf der Kundenseite). */
export function DiagnosisView({ organizationId, compact = false, emptyHint = false }: { organizationId: string; compact?: boolean; emptyHint?: boolean }) {
  const diagnosis = useOrganizationDiagnosis(organizationId);
  const agents = diagnosis.data?.agents ?? [];
  if (agents.length === 0) return emptyHint && diagnosis.data ? <p className="px-4 py-3 text-ink-3">Für diesen Kunden ist noch kein Monitoring-Agent eingerichtet (Verwaltung → Monitoring).</p> : null;
  return (
    <div className={cn("space-y-2", !compact && "px-4 py-3")} aria-label="Systemdiagnose">
      {agents.map((a) => (
        <AgentDiagnosis key={a.id} agent={a} organizationId={organizationId} compact={compact} />
      ))}
    </div>
  );
}
