"use client";

import { Check, Minus, X } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Input, Label } from "@/components/ui/input";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import { showError } from "@/lib/client/queries";
import {
  useLexwareSettings,
  useSyncLexware,
  useTestLexware,
  useUpdateLexwareSettings,
  type LexwareSettingsDto,
  type LexwareTestResultDto,
} from "@/lib/client/lexware";
import { formatDateTime, formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Panel } from "./shared";

const code = "rounded bg-surface-2 px-1 font-mono text-[12px]";

function TestResult({ result, at }: { result: LexwareTestResultDto; at: Date }) {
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
              <span className="text-ink-3"> – {step.ok === true ? "in Ordnung" : step.ok === false ? "fehlgeschlagen" : "nicht prüfbar"}</span>
              <span className="block text-[12px] text-ink-2">{step.message}</span>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function ApiKeyForm({ settings }: { settings: LexwareSettingsDto }) {
  const id = React.useId();
  const confirm = useConfirm();
  const [value, setValue] = React.useState("");
  const update = useUpdateLexwareSettings();
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    update.mutate(
      { apiKey: value.trim() },
      {
        onSuccess: () => {
          setValue("");
          toast.success(settings.apiKey.stored ? "API-Schlüssel ersetzt" : "API-Schlüssel gespeichert");
        },
      },
    );
  };
  const remove = async () => {
    const ok = await confirm({
      title: "API-Schlüssel entfernen?",
      description: "Der Abgleich wird ausgeschaltet. Bereits übernommene Kunden und Ansprechpartner bleiben unverändert erhalten.",
      confirmLabel: "Schlüssel entfernen",
      danger: true,
    });
    if (ok) update.mutate({ apiKey: null }, { onSuccess: () => toast.success("API-Schlüssel entfernt"), onError: showError });
  };
  return (
    <form onSubmit={save}>
      <Label htmlFor={id}>{settings.apiKey.stored ? "Neuer API-Schlüssel (ersetzt den hinterlegten)" : "API-Schlüssel"}</Label>
      <div className="flex flex-wrap gap-2">
        <Input
          id={id}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          maxLength={500}
          placeholder="Schlüssel aus Lexware Office einfügen"
          className="min-w-0 flex-[1_1_16rem] sm:max-w-md"
          disabled={!settings.encryptionConfigured}
        />
        <Button type="submit" variant="primary" disabled={!value.trim() || update.isPending || !settings.encryptionConfigured}>
          Schlüssel speichern
        </Button>
        {settings.apiKey.stored ? (
          <Button variant="danger" disabled={update.isPending} onClick={remove}>
            Schlüssel entfernen
          </Button>
        ) : null}
      </div>
      {update.error ? (
        <p className="mt-1 text-[12px] text-danger">{update.error.message}</p>
      ) : (
        <p className="mt-1 text-[12px] text-ink-3">Der Schlüssel wird verschlüsselt gespeichert und nie wieder angezeigt – auch nicht für Administratoren.</p>
      )}
    </form>
  );
}

function LastRun({ settings }: { settings: LexwareSettingsDto }) {
  const run = settings.lastRun;
  if (!run) return <p className="text-ink-2">Noch kein Abgleich.</p>;
  if (settings.running) return <p className="text-ink-2">Läuft seit {formatDateTime(run.startedAt)} …</p>;
  const c = run.counts;
  return (
    <div role="status" aria-label="Ergebnis des letzten Abgleichs" className="space-y-1.5">
      <p className="text-ink-2">
        {formatDateTime(run.finishedAt ?? run.startedAt)} ({formatRelative(run.finishedAt ?? run.startedAt)}) · {run.trigger === "manual" ? "von Hand gestartet" : "stündlicher Lauf"}
        {run.error ? <span className="text-danger"> · abgebrochen</span> : null}
      </p>
      {c ? (
        <>
          <ul className="flex flex-wrap gap-x-4 gap-y-1" aria-label="Kunden">
            <li data-count="created"><span className="tnum font-medium">{c.created}</span> neu</li>
            <li data-count="updated"><span className="tnum font-medium">{c.updated}</span> aktualisiert</li>
            <li data-count="unchanged" className="text-ink-2"><span className="tnum">{c.unchanged}</span> unverändert</li>
            <li data-count="skipped" className="text-ink-2"><span className="tnum">{c.skipped}</span> übersprungen</li>
            <li data-count="errors" className={cn(c.errors > 0 ? "text-danger" : "text-ink-2")}><span className="tnum">{c.errors}</span> Fehler</li>
          </ul>
          <p className="text-[12px] text-ink-2">
            {c.fetched} Kontakte mit Kundenrolle gelesen ({run.pages} {run.pages === 1 ? "Seite" : "Seiten"}) · Ansprechpartner: {c.contactsCreated} neu, {c.contactsUpdated} aktualisiert, {c.contactsSkipped} übersprungen · {c.domainsAdded} Domains hinzugefügt
            {c.archived > 0 ? ` · ${c.archived} archiviert (deaktiviert)` : ""}
            {(c.deleted ?? 0) > 0 ? ` · ${c.deleted} gelöscht (in Lexware entfernt)` : ""}
            {(c.removedDeactivated ?? 0) > 0 ? ` · ${c.removedDeactivated} deaktiviert (in Lexware entfernt, mit Verlauf)` : ""}
            {c.conflicts > 0 ? ` · ${c.conflicts} Konflikte` : ""}
          </p>
        </>
      ) : null}
      {run.issues.length > 0 ? (
        <details className="text-[12px]">
          <summary className="cursor-pointer text-ink-2 hover:text-ink">Hinweise ({run.issues.length + run.moreIssues})</summary>
          <ul className="mt-1.5 space-y-1 border-l-2 border-line pl-3">
            {run.issues.map((issue, i) => (
              <li key={i} className="wrap-anywhere">
                {issue.name ? <span className="font-medium">{issue.name}: </span> : null}
                {issue.message}
              </li>
            ))}
            {run.moreIssues > 0 ? <li className="text-ink-3">… und {run.moreIssues} weitere</li> : null}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function SettingsPanel({ settings }: { settings: LexwareSettingsDto }) {
  const confirm = useConfirm();
  const update = useUpdateLexwareSettings();
  const test = useTestLexware();
  const sync = useSyncLexware();
  const [tested, setTested] = React.useState<{ result: LexwareTestResultDto; at: Date } | null>(null);
  const run = settings.lastRun;

  const toggle = async () => {
    const turnOff = settings.enabled;
    const ok = await confirm(
      turnOff
        ? { title: "Abgleich ausschalten?", description: "Kunden werden dann weder stündlich noch von Hand aus Lexware Office übernommen. Bereits übernommene Kunden bleiben unverändert.", confirmLabel: "Abgleich ausschalten" }
        : { title: "Abgleich einschalten?", description: "Kunden mit Firmenangaben werden stündlich aus Lexware Office übernommen und aktualisiert.", confirmLabel: "Abgleich einschalten" },
    );
    if (ok) update.mutate({ enabled: !turnOff }, { onSuccess: () => toast.success(turnOff ? "Abgleich ausgeschaltet" : "Abgleich eingeschaltet"), onError: showError });
  };

  return (
    <Panel
      title="Lexware Office"
      description="Kunden (Firmen) und ihre Ansprechpartner werden aus Lexware Office übernommen – nur in diese Richtung; in Lexware wird nichts geändert."
      action={
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={!settings.apiKey.stored || test.isPending}
            onClick={() => test.mutate(undefined, { onSuccess: (result) => setTested({ result, at: new Date() }), onError: showError })}
          >
            {test.isPending ? "Verbindung wird getestet …" : "Verbindung testen"}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={!settings.enabled || !settings.apiKey.stored || sync.isPending || settings.running}
            onClick={() =>
              sync.mutate(undefined, {
                onSuccess: ({ result }) => (result.ok ? toast.success(`Abgleich abgeschlossen: ${result.counts.created} neu, ${result.counts.updated} aktualisiert`) : toast.error(result.error ?? "Abgleich abgebrochen")),
                onError: showError,
              })
            }
          >
            {sync.isPending ? "Abgleich läuft …" : "Jetzt abgleichen"}
          </Button>
        </div>
      }
    >
      {!settings.encryptionConfigured ? (
        <div role="alert" className="m-3 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-[12px] text-danger">
          Auf dem Server fehlt der Schlüssel für gespeicherte Zugangsdaten (<code className={code}>SETTINGS_ENCRYPTION_KEY</code>). Ohne ihn lässt sich kein API-Schlüssel speichern. Bei der Installation mit{" "}
          <code className={code}>infra/host/install.sh</code> wird er automatisch erzeugt; sonst siehe <code className={code}>docs/LEXWARE.md</code>.
        </div>
      ) : null}
      <dl className="grid gap-x-6 gap-y-2.5 px-4 py-3.5 sm:grid-cols-[10rem_minmax(0,1fr)] [&_dt]:text-[12px] [&_dt]:text-ink-3 sm:[&_dt]:pt-0.5">
        <dt>Abgleich</dt>
        <dd className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className={cn("inline-flex h-5 items-center rounded px-1.5 text-[11px] font-medium", settings.enabled ? "bg-ok-soft text-ok" : "bg-surface-2 text-ink-2")}>{settings.enabled ? "Eingeschaltet" : "Ausgeschaltet"}</span>
          <span className="text-ink-2">{settings.enabled ? `Automatisch alle ${settings.intervalMinutes} Minuten und mit „Jetzt abgleichen“.` : "Es werden keine Kunden übernommen."}</span>
          <Button size="sm" disabled={update.isPending || (!settings.enabled && !settings.apiKey.stored)} onClick={toggle}>
            {settings.enabled ? "Abgleich ausschalten" : "Abgleich einschalten"}
          </Button>
        </dd>
        <dt>API-Schlüssel</dt>
        <dd className="text-ink-2" data-testid="lexware-key-state">
          {settings.apiKey.stored ? `Hinterlegt, endet auf „…${settings.apiKey.last4 ?? ""}“${settings.apiKey.updatedAt ? ` (seit ${formatDateTime(settings.apiKey.updatedAt)})` : ""}` : "Nicht hinterlegt"}
        </dd>
        <dt>Letzter Abgleich</dt>
        <dd>
          <LastRun settings={settings} />
        </dd>
        <dt>Letzter Fehler</dt>
        <dd className="wrap-anywhere">
          {run?.error ? (
            <span className="text-danger">
              {run.error} <span className="text-ink-3">({formatDateTime(run.finishedAt ?? run.startedAt)})</span>
            </span>
          ) : (
            <span className="text-ink-2">Keiner{run ? " – der letzte Abgleich war vollständig." : "."}</span>
          )}
        </dd>
        <dt>Letzter vollständiger Abgleich</dt>
        <dd className="text-ink-2">{settings.lastSuccessAt ? formatDateTime(settings.lastSuccessAt) : "–"}</dd>
      </dl>
      <div className="border-t border-line px-4 py-3.5">
        <ApiKeyForm settings={settings} />
      </div>
      {tested ? <TestResult result={tested.result} at={tested.at} /> : null}
    </Panel>
  );
}

function HelpPanel() {
  return (
    <Panel title="So erhalten Sie den API-Schlüssel" description="Einmalig in Lexware Office, mit einem Benutzer, der Einstellungen ändern darf.">
      <ol className="max-w-3xl list-decimal space-y-1.5 py-3.5 pr-4 pl-9 text-ink-2">
        <li>In Lexware Office anmelden und unter „Einstellungen“ → „Erweiterungen“ die „Öffentliche API“ (Public API) öffnen.</li>
        <li>Einen neuen API-Schlüssel erzeugen. Lexware zeigt ihn nur dieses eine Mal an – sofort kopieren.</li>
        <li>Den Schlüssel oben einfügen, „Schlüssel speichern“ und „Verbindung testen“ wählen.</li>
        <li>Mit „Jetzt abgleichen“ den ersten Abgleich starten. Danach läuft er stündlich von selbst.</li>
      </ol>
      <p className="max-w-3xl px-4 pb-3.5 text-[12px] text-ink-3">
        Übernommen werden nur Kontakte mit Kundenrolle, die Firmenangaben haben (keine Privatpersonen): Firmenname, Kundennummer, Rechnungsanschrift, Telefon, E-Mail-Domains (ohne Freemail-Anbieter) und Ansprechpartner mit E-Mail-Adresse. Archivierte Kontakte werden
        nicht neu angelegt; bereits übernommene werden deaktiviert. Im ServiceDesk wird nie etwas gelöscht.
      </p>
    </Panel>
  );
}

/** Verwaltung → Lexware Office. */
export function LexwareTab() {
  const settings = useLexwareSettings();
  return (
    <div className="space-y-5">
      <ErrorNote error={settings.error} />
      {settings.isLoading ? <Skeleton className="h-40" /> : null}
      {settings.data ? <SettingsPanel settings={settings.data} /> : null}
      <HelpPanel />
    </div>
  );
}
