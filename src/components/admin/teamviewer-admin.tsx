"use client";

import { Check, Minus, X } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Checkbox, Input, Label } from "@/components/ui/input";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import { showError } from "@/lib/client/queries";
import { useTeamViewerSettings, useTestTeamViewer, useUpdateTeamViewerSettings, type TeamViewerSettingsDto, type TeamViewerTestResultDto } from "@/lib/client/teamviewer";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Panel } from "./shared";

const code = "rounded bg-surface-2 px-1 font-mono text-[12px]";

function TestResult({ result, at }: { result: TeamViewerTestResultDto; at: Date }) {
  return (
    <div role="status" aria-label="Ergebnis des Verbindungstests" className="border-t border-line px-4 py-3">
      <p className={cn("font-medium", result.ok ? "text-ok" : "text-danger")}>
        {result.ok ? "Verbindungstest bestanden" : "Verbindungstest fehlgeschlagen"} <span className="font-normal text-ink-3">· {formatDateTime(at)}</span>
      </p>
      <ol className="mt-2 space-y-1.5">
        {result.steps.map((step) => (
          <li key={step.step} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-1.5" data-step={step.step} data-ok={String(step.ok)}>
            {step.ok === true ? <Check className="mt-0.5 size-4 text-ok" aria-hidden /> : step.ok === false ? <X className="mt-0.5 size-4 text-danger" aria-hidden /> : <Minus className="mt-0.5 size-4 text-ink-3" aria-hidden />}
            <span className="min-w-0 wrap-anywhere">
              <span className="font-medium">{step.step}</span>
              <span className="text-ink-3"> – {step.ok === true ? "in Ordnung" : step.ok === false ? "fehlgeschlagen" : "Hinweis"}</span>
              <span className="block text-[12px] text-ink-2">{step.message}</span>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function TokenForm({ settings }: { settings: TeamViewerSettingsDto }) {
  const id = React.useId();
  const confirm = useConfirm();
  const [value, setValue] = React.useState("");
  const update = useUpdateTeamViewerSettings();
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    update.mutate(
      { token: value.trim() },
      {
        onSuccess: () => {
          setValue("");
          toast.success(settings.token.stored ? "Skript-Token ersetzt" : "Skript-Token gespeichert");
        },
      },
    );
  };
  const remove = async () => {
    const ok = await confirm({
      title: "Skript-Token entfernen?",
      description: "Die Fernwartung wird ausgeschaltet. Bestehende Servicefälle bleiben in TeamViewer bestehen; im ServiceDesk werden sie nicht mehr abgeglichen.",
      confirmLabel: "Token entfernen",
      danger: true,
    });
    if (ok)
      update.mutate(
        { token: null },
        {
          onSuccess: () => toast.success("Skript-Token entfernt"),
          onError: showError,
        },
      );
  };
  return (
    <form onSubmit={save}>
      <Label htmlFor={id}>{settings.token.stored ? "Neues Skript-Token (ersetzt das hinterlegte)" : "Skript-Token"}</Label>
      <div className="flex flex-wrap gap-2">
        <Input
          id={id}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          maxLength={500}
          placeholder="Token aus der TeamViewer Management Console einfügen"
          className="min-w-0 flex-[1_1_16rem] sm:max-w-md"
          disabled={!settings.encryptionConfigured}
        />
        <Button type="submit" variant="primary" disabled={!value.trim() || update.isPending || !settings.encryptionConfigured}>
          Token speichern
        </Button>
        {settings.token.stored ? (
          <Button variant="danger" disabled={update.isPending} onClick={remove}>
            Token entfernen
          </Button>
        ) : null}
      </div>
      {update.error ? <p className="mt-1 text-[12px] text-danger">{update.error.message}</p> : <p className="mt-1 text-[12px] text-ink-3">Das Token wird verschlüsselt gespeichert und nie wieder angezeigt – auch nicht für Administratoren.</p>}
    </form>
  );
}

function GroupForm({ settings }: { settings: TeamViewerSettingsDto }) {
  const id = React.useId();
  const [value, setValue] = React.useState(settings.groupName);
  const update = useUpdateTeamViewerSettings();
  const dirty = value.trim() !== settings.groupName;
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        update.mutate(
          { groupName: value.trim() },
          {
            onSuccess: () => toast.success("Gruppe gespeichert"),
            onError: showError,
          },
        );
      }}
    >
      <Label htmlFor={id} className="sr-only">
        Gruppe in TeamViewer
      </Label>
      <Input id={id} value={value} onChange={(e) => setValue(e.target.value)} maxLength={60} className="w-56" />
      <Button type="submit" size="sm" disabled={!dirty || !value.trim() || update.isPending}>
        Speichern
      </Button>
    </form>
  );
}

/** Direktverbindungen ohne Servicefall (docs/TEAMVIEWER.md): ein/aus, Mindestdauer, Stand des Abrufs. */
function DirectSettings({ settings }: { settings: TeamViewerSettingsDto }) {
  const update = useUpdateTeamViewerSettings();
  const d = settings.direct;
  const [min, setMin] = React.useState(String(d.minMinutes));
  const save = (patch: { directConnections?: boolean; directMinMinutes?: number }, message: string) => update.mutate(patch, { onSuccess: () => toast.success(message), onError: showError });
  return (
    <div className="space-y-1.5" data-testid="teamviewer-direct">
      <label className="flex items-center gap-2">
        <Checkbox checked={d.enabled} disabled={update.isPending} onChange={(e) => save({ directConnections: e.target.checked }, e.target.checked ? "Direktverbindungen werden erfasst" : "Direktverbindungen werden nicht mehr erfasst")} />
        Fernwartungen ohne Servicefall aus den Verbindungsberichten erfassen
      </label>
      <form
        className="flex flex-wrap items-center gap-2 text-[12px] text-ink-2"
        onSubmit={(e) => {
          e.preventDefault();
          const value = Number(min);
          if (!Number.isInteger(value) || value < 1 || value > 60) return toast.error("Bitte 1 bis 60 Minuten angeben.");
          save({ directMinMinutes: value }, "Mindestdauer gespeichert");
        }}
      >
        Kürzer als
        <Input type="number" min={1} max={60} value={min} onChange={(e) => setMin(e.target.value)} className="h-7 w-16" aria-label="Mindestdauer in Minuten" />
        Minuten nicht erfassen
        <Button type="submit" size="sm" disabled={update.isPending || min === String(d.minMinutes)}>
          Speichern
        </Button>
      </form>
      <p className="text-[12px] text-ink-2">
        <span className="tnum">{d.open}</span> ohne Buchung{d.unassigned ? <>, davon <span className="tnum">{d.unassigned}</span> ohne Kunde</> : null} · Computerliste:{" "}
        {d.devicesAvailable === true ? `${d.devices} Geräte mit TeamViewer-ID` : d.devicesAvailable === false ? "nicht abrufbar (Recht fehlt)" : "noch nicht abgerufen"} · eingelesen bis {d.syncedAt ? formatDateTime(d.syncedAt) : "–"}
      </p>
      {d.error ? <p className="text-[12px] text-danger">{d.error}</p> : null}
      <p className="text-[12px] text-ink-3">
        Zuordnung zum Kunden: früher zugeordnetes Gerät, TeamViewer-ID vom Monitoring-Agenten, TeamViewer-Gruppe mit dem Namen des Kunden. Gebucht wird nie automatisch – unter Zeiterfassung → „Fernwartungen“ bzw. am Ticket mit „Zeit
        übernehmen“.
      </p>
    </div>
  );
}

function SettingsPanel({ settings }: { settings: TeamViewerSettingsDto }) {
  const confirm = useConfirm();
  const update = useUpdateTeamViewerSettings();
  const test = useTestTeamViewer();
  const [tested, setTested] = React.useState<{
    result: TeamViewerTestResultDto;
    at: Date;
  } | null>(null);

  const toggle = async () => {
    const turnOff = settings.enabled;
    const ok = await confirm(
      turnOff
        ? {
            title: "Fernwartung ausschalten?",
            description: "Am Ticket lassen sich dann keine Servicefälle mehr anlegen; offene werden nicht mehr abgeglichen.",
            confirmLabel: "Ausschalten",
          }
        : {
            title: "Fernwartung einschalten?",
            description: "Mitarbeiter können am Ticket mit „Fernwartung starten“ Servicefälle in TeamViewer anlegen.",
            confirmLabel: "Einschalten",
          },
    );
    if (ok)
      update.mutate(
        { enabled: !turnOff },
        {
          onSuccess: () => toast.success(turnOff ? "Fernwartung ausgeschaltet" : "Fernwartung eingeschaltet"),
          onError: showError,
        },
      );
  };

  return (
    <Panel
      title="TeamViewer"
      description="Fernwartung direkt aus dem Ticket: Der ServiceDesk legt einen Servicefall an, der Kunde verbindet sich über einen Link – ohne ID und Kennwort."
      action={
        <Button
          size="sm"
          disabled={!settings.token.stored || test.isPending}
          onClick={() =>
            test.mutate(undefined, {
              onSuccess: (result) => setTested({ result, at: new Date() }),
              onError: showError,
            })
          }
        >
          {test.isPending ? "Verbindung wird getestet …" : "Verbindung testen"}
        </Button>
      }
    >
      {!settings.encryptionConfigured ? (
        <div role="alert" className="m-3 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-[12px] text-danger">
          Auf dem Server fehlt der Schlüssel für gespeicherte Zugangsdaten (<code className={code}>SETTINGS_ENCRYPTION_KEY</code>). Ohne ihn lässt sich kein Token speichern.
        </div>
      ) : null}
      <dl className="grid gap-x-6 gap-y-2.5 px-4 py-3.5 sm:grid-cols-[10rem_minmax(0,1fr)] [&_dt]:text-[12px] [&_dt]:text-ink-3 sm:[&_dt]:pt-0.5">
        <dt>Fernwartung</dt>
        <dd className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className={cn("inline-flex h-5 items-center rounded px-1.5 text-[11px] font-medium", settings.enabled ? "bg-ok-soft text-ok" : "bg-surface-2 text-ink-2")}>{settings.enabled ? "Eingeschaltet" : "Ausgeschaltet"}</span>
          <Button size="sm" disabled={update.isPending || (!settings.enabled && !settings.token.stored)} onClick={toggle}>
            {settings.enabled ? "Ausschalten" : "Einschalten"}
          </Button>
        </dd>
        <dt>Skript-Token</dt>
        <dd className="text-ink-2" data-testid="teamviewer-token-state">
          {settings.token.stored ? `Hinterlegt, endet auf „…${settings.token.last4 ?? ""}“${settings.token.updatedAt ? ` (seit ${formatDateTime(settings.token.updatedAt)})` : ""}` : "Nicht hinterlegt"}
        </dd>
        <dt>Gruppe in TeamViewer</dt>
        <dd>
          <GroupForm key={settings.groupName} settings={settings} />
          <p className="mt-1 text-[12px] text-ink-3">In dieser Gruppe der Service-Warteschlange erscheinen die Servicefälle. TeamViewer legt sie bei Bedarf an.</p>
        </dd>
        <dt>Dauer der Sitzungen</dt>
        <dd className="text-ink-2">
          {settings.reportsAvailable === true
            ? "Aus den Verbindungsberichten von TeamViewer."
            : settings.reportsAvailable === false
              ? "Verbindungsberichte nicht abrufbar – Zeitvorschlag aus Anlegen und Beenden im ServiceDesk."
              : "Noch nicht geprüft („Verbindung testen“)."}
        </dd>
        <dt>Servicefälle</dt>
        <dd className="text-ink-2">
          <span className="tnum">{settings.openSessions}</span> offen, <span className="tnum">{settings.totalSessions}</span> insgesamt
        </dd>
        <dt>Direktverbindungen</dt>
        <dd>
          <DirectSettings key={settings.direct.minMinutes} settings={settings} />
        </dd>
        <dt>Letzter Abgleich</dt>
        <dd className="wrap-anywhere text-ink-2">
          {settings.lastSyncAt ? formatDateTime(settings.lastSyncAt) : "–"}
          {settings.lastSyncError ? <span className="block text-danger">{settings.lastSyncError}</span> : null}
        </dd>
      </dl>
      <div className="border-t border-line px-4 py-3.5">
        <TokenForm settings={settings} />
      </div>
      {tested ? <TestResult result={tested.result} at={tested.at} /> : null}
    </Panel>
  );
}

function HelpPanel() {
  return (
    <Panel title="So erhalten Sie das Skript-Token" description="Einmalig in der TeamViewer Management Console (web.teamviewer.com), mit dem Konto, dem die Lizenz gehört.">
      <ol className="max-w-3xl list-decimal space-y-1.5 py-3.5 pr-4 pl-9 text-ink-2">
        <li>Oben rechts auf den eigenen Namen klicken → „Profil bearbeiten“ → „Apps“ → „Skript-Token erstellen“.</li>
        <li>
          Rechte setzen: <span className="font-medium text-ink">Sitzungsverwaltung</span> – Servicefälle anlegen, anzeigen und bearbeiten; <span className="font-medium text-ink">Benutzerverwaltung</span> – anzeigen; falls angeboten{" "}
          <span className="font-medium text-ink">Verbindungsberichte</span> – anzeigen; für die Zuordnung von Direktverbindungen <span className="font-medium text-ink">Computer &amp; Kontakte</span> – anzeigen.
        </li>
        <li>Das Token oben einfügen, „Token speichern“ und „Verbindung testen“ wählen.</li>
      </ol>
      <p className="max-w-3xl px-4 pb-3.5 text-[12px] text-ink-3">
        An TeamViewer gehen nur Ticketnummer, Betreff sowie Name und E-Mail des Ansprechpartners – keine Inhalte der Unterhaltung. Servicefälle werden dem Mitarbeiter zugewiesen, dessen TeamViewer-Konto dieselbe E-Mail-Adresse hat; sonst erscheinen
        sie unzugewiesen in der Gruppe. Den Link für den Kunden sendet der ServiceDesk nie selbst: Er kommt als Entwurf in die Antwort und – wenn gewünscht – ins Kundenportal. Für TeamViewer ist ein Auftragsverarbeitungsvertrag nötig.
      </p>
    </Panel>
  );
}

/** Verwaltung → TeamViewer. */
export function TeamViewerTab() {
  const settings = useTeamViewerSettings();
  return (
    <div className="space-y-5">
      <ErrorNote error={settings.error} />
      {settings.isLoading ? <Skeleton className="h-40" /> : null}
      {settings.data ? <SettingsPanel settings={settings.data} /> : null}
      <HelpPanel />
    </div>
  );
}
