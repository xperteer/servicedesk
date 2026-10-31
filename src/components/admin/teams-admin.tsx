"use client";

import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Input, Label } from "@/components/ui/input";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import { showError } from "@/lib/client/queries";
import { useTeamsSettings, useTestTeams, useUpdateTeamsSettings, type TeamsSettingsDto, type TeamsTestResultDto } from "@/lib/client/teams";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Panel } from "./shared";

const code = "rounded bg-surface-2 px-1 font-mono text-[12px]";

function WebhookForm({ settings }: { settings: TeamsSettingsDto }) {
  const id = React.useId();
  const confirm = useConfirm();
  const [value, setValue] = React.useState("");
  const update = useUpdateTeamsSettings();
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    update.mutate(
      { webhookUrl: value.trim() },
      {
        onSuccess: () => {
          setValue("");
          toast.success(settings.webhook.stored ? "Adresse ersetzt" : "Adresse gespeichert");
        },
      },
    );
  };
  const remove = async () => {
    const ok = await confirm({
      title: "Teams-Adresse entfernen?",
      description: "Die Anbindung wird dabei ausgeschaltet. Bereits gesendete Meldungen bleiben in Teams bestehen.",
      confirmLabel: "Adresse entfernen",
      danger: true,
    });
    if (ok) update.mutate({ webhookUrl: null, enabled: false }, { onSuccess: () => toast.success("Adresse entfernt"), onError: showError });
  };
  return (
    <form onSubmit={save}>
      <Label htmlFor={id}>{settings.webhook.stored ? "Neue Adresse (ersetzt die hinterlegte)" : "Adresse des Teams-Kanals"}</Label>
      <div className="flex flex-wrap gap-2">
        <Input
          id={id}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          maxLength={2000}
          placeholder="https://… aus dem Teams-Workflow einfügen"
          className="min-w-0 flex-[1_1_16rem] sm:max-w-xl"
          disabled={!settings.encryptionConfigured}
        />
        <Button type="submit" variant="primary" disabled={!value.trim() || update.isPending || !settings.encryptionConfigured}>
          Adresse speichern
        </Button>
        {settings.webhook.stored ? (
          <Button variant="danger" disabled={update.isPending} onClick={remove}>
            Adresse entfernen
          </Button>
        ) : null}
      </div>
      {update.error ? (
        <p role="alert" className="mt-1 text-[12px] text-danger">
          {update.error.message}
        </p>
      ) : (
        <p className="mt-1 text-[12px] text-ink-3">Die Adresse wird verschlüsselt gespeichert und nie wieder angezeigt – sie berechtigt jeden, in den Kanal zu schreiben.</p>
      )}
    </form>
  );
}

function SettingsPanel({ settings }: { settings: TeamsSettingsDto }) {
  const confirm = useConfirm();
  const update = useUpdateTeamsSettings();
  const test = useTestTeams();
  const [tested, setTested] = React.useState<{ result: TeamsTestResultDto; at: Date } | null>(null);

  const toggle = async () => {
    const turnOff = settings.enabled;
    const ok = await confirm(
      turnOff
        ? { title: "Teams-Meldungen ausschalten?", description: "Neue Tickets werden dann nicht mehr in den Kanal gemeldet.", confirmLabel: "Ausschalten" }
        : { title: "Teams-Meldungen einschalten?", description: "Jedes neue Ticket aus E-Mail und Kundenportal wird in den Kanal gemeldet – mit Ticketnummer, Kunde, Betreff und Priorität.", confirmLabel: "Einschalten" },
    );
    if (ok) update.mutate({ enabled: !turnOff }, { onSuccess: () => toast.success(turnOff ? "Teams-Meldungen ausgeschaltet" : "Teams-Meldungen eingeschaltet"), onError: showError });
  };

  return (
    <Panel
      title="Microsoft Teams"
      description="Neue Tickets aus E-Mail und Kundenportal erscheinen als Nachricht in einem Teams-Kanal – damit das Team sie sieht, ohne die Anwendung offen zu haben."
      action={
        <Button
          size="sm"
          disabled={!settings.webhook.stored || test.isPending}
          onClick={() =>
            test.mutate(undefined, {
              onSuccess: (result) => setTested({ result, at: new Date() }),
              onError: showError,
            })
          }
        >
          {test.isPending ? "Wird gesendet …" : "Testnachricht senden"}
        </Button>
      }
    >
      {!settings.encryptionConfigured ? (
        <div role="alert" className="m-3 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-[12px] text-danger">
          Auf dem Server fehlt der Schlüssel für gespeicherte Zugangsdaten (<code className={code}>SETTINGS_ENCRYPTION_KEY</code>). Ohne ihn lässt sich keine Adresse speichern.
        </div>
      ) : null}
      <dl className="grid gap-x-6 gap-y-2.5 px-4 py-3.5 sm:grid-cols-[10rem_minmax(0,1fr)] [&_dt]:text-[12px] [&_dt]:text-ink-3 sm:[&_dt]:pt-0.5">
        <dt>Meldungen</dt>
        <dd className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className={cn("inline-flex h-5 items-center rounded px-1.5 text-[11px] font-medium", settings.enabled ? "bg-ok-soft text-ok" : "bg-surface-2 text-ink-2")}>{settings.enabled ? "Eingeschaltet" : "Ausgeschaltet"}</span>
          <Button size="sm" disabled={update.isPending || (!settings.enabled && !settings.webhook.stored)} onClick={toggle}>
            {settings.enabled ? "Ausschalten" : "Einschalten"}
          </Button>
        </dd>
        <dt>Kanal-Adresse</dt>
        <dd className="text-ink-2" data-testid="teams-webhook-state">
          {settings.webhook.stored ? `Hinterlegt, endet auf „…${settings.webhook.last4 ?? ""}“${settings.webhook.updatedAt ? ` (seit ${formatDateTime(settings.webhook.updatedAt)})` : ""}` : "Nicht hinterlegt"}
        </dd>
        <dt>Letzte Meldung</dt>
        <dd className="wrap-anywhere text-ink-2">
          {settings.lastSentAt ? formatDateTime(settings.lastSentAt) : "–"}
          {settings.lastError ? (
            <span className="block text-danger" data-testid="teams-last-error">
              {settings.lastError}
              {settings.lastErrorAt ? <span className="text-ink-3"> · {formatDateTime(settings.lastErrorAt)}</span> : null}
            </span>
          ) : null}
        </dd>
      </dl>
      <div className="border-t border-line px-4 py-3.5">
        <WebhookForm settings={settings} />
      </div>
      {tested ? (
        <div role="status" className="border-t border-line px-4 py-3 text-[13px]">
          <p className={cn("font-medium", tested.result.ok ? "text-ok" : "text-danger")}>
            {tested.result.ok ? "Testnachricht gesendet" : "Testnachricht fehlgeschlagen"} <span className="font-normal text-ink-3">· {formatDateTime(tested.at)}</span>
          </p>
          <p className="mt-1 text-ink-2">{tested.result.message}</p>
        </div>
      ) : null}
    </Panel>
  );
}

function HelpPanel() {
  return (
    <Panel title="So richten Sie den Kanal ein" description="Einmalig in Microsoft Teams – mit einem Konto, das im Kanal schreiben darf.">
      <ol className="max-w-3xl list-decimal space-y-1.5 py-3.5 pr-4 pl-9 text-ink-2">
        <li>Im gewünschten Teams-Kanal über „…“ den Eintrag „Workflows“ öffnen.</li>
        <li>
          Die Vorlage „Mit einem Webhook-Aufruf in einen Kanal posten“ (bzw. „Post to a channel when a webhook request is received“) wählen und den Kanal bestätigen.
        </li>
        <li>Die angezeigte Adresse kopieren und oben einfügen. Danach „Testnachricht senden“.</li>
      </ol>
      <p className="px-4 pb-3.5 text-[12px] text-ink-3">Die Adresse ist ein Geheimnis: Wer sie hat, kann in den Kanal schreiben. Bei Verlust im Workflow eine neue erzeugen und hier ersetzen.</p>
    </Panel>
  );
}

export function TeamsTab() {
  const settings = useTeamsSettings();
  return (
    <div className="space-y-4">
      {settings.isLoading ? (
        <Skeleton className="h-40" />
      ) : settings.error ? (
        <ErrorNote error={settings.error} />
      ) : settings.data ? (
        <SettingsPanel settings={settings.data} />
      ) : null}
      <HelpPanel />
    </div>
  );
}
