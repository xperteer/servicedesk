"use client";

import { Check, Minus, X } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Input, Label, NativeSelect } from "@/components/ui/input";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import {
  useAiCosts,
  useAiSettings,
  useReindexAi,
  useTestAi,
  useUpdateAiPrices,
  useUpdateAiSettings,
  type AiSettingsDto,
  type AiTestResultDto,
} from "@/lib/client/ai";
import { showError } from "@/lib/client/queries";
import { formatDateTime } from "@/lib/format";
import { AI_PROVIDER_LABEL, AI_PURPOSE_LABEL } from "@/lib/labels";
import { cn } from "@/lib/utils";
import type { AiSettingsInput } from "@/modules/ai/schemas";
import { formatCostMicros, formatPrice, parsePrice } from "@/modules/ai/cost";
import { bodyRow, headRow, Panel, th } from "./shared";

/** Verwaltung → KI: Schalter und Budget, Sprachmodell, Azure OpenAI (Embeddings und Chat), Preise, Kostenübersicht. */

const code = "rounded bg-surface-2 px-1 font-mono text-[12px]";
const dl = "grid gap-x-6 gap-y-2.5 px-4 py-3.5 sm:grid-cols-[11rem_minmax(0,1fr)] [&_dt]:text-[12px] [&_dt]:text-ink-3 sm:[&_dt]:pt-1.5";
const number = new Intl.NumberFormat("de-DE");

function TestResult({ result, at, label }: { result: AiTestResultDto; at: Date; label: string }) {
  return (
    <div role="status" aria-label={label} className="border-t border-line px-4 py-3">
      <p className={cn("font-medium", result.ok ? "text-ok" : "text-danger")}>
        {result.ok ? "Verbindungstest bestanden" : "Verbindungstest fehlgeschlagen"} <span className="font-normal text-ink-3">· {formatDateTime(at)}</span>
      </p>
      <ol className="mt-2 space-y-1.5">
        {result.steps.map((step) => (
          <li key={step.step} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-1.5" data-step={step.step} data-ok={String(step.ok)}>
            {step.ok === true ? <Check className="mt-0.5 size-4 text-ok" aria-hidden /> : step.ok === false ? <X className="mt-0.5 size-4 text-danger" aria-hidden /> : <Minus className="mt-0.5 size-4 text-ink-3" aria-hidden />}
            <span className="min-w-0 wrap-anywhere">
              <span className="font-medium">{step.step}</span>
              <span className="block text-[12px] text-ink-2">{step.message}</span>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function SecretState({ state, testId }: { state: { stored: boolean; last4?: string | null }; testId?: string }) {
  return (
    <span className="text-[12px] text-ink-3" data-testid={testId}>
      {state.stored ? `hinterlegt${state.last4 ? `, endet auf „…${state.last4}“` : ""} – leer lassen, um ihn zu behalten` : "nicht hinterlegt"}
    </span>
  );
}

function useSave() {
  const update = useUpdateAiSettings();
  const save = (patch: AiSettingsInput, message: string, onDone?: () => void) => update.mutate(patch, { onSuccess: () => (toast.success(message), onDone?.()), onError: showError });
  return { update, save };
}

// ───────────── Schalter und Budget ─────────────

function StatusPanel({ settings }: { settings: AiSettingsDto }) {
  const confirm = useConfirm();
  const { update, save } = useSave();
  const [budget, setBudget] = React.useState(settings.budget.limitCents === null ? "" : (settings.budget.limitCents / 100).toFixed(2).replace(".", ","));
  // Eingerichtete Modelle ohne Preis: Ihre Aufrufe zählen nicht gegen das Budget.
  const unpriced = settings.prices.filter((p) => p.configured && p.inputPer1M === null);
  const [currency, setCurrency] = React.useState(settings.currency);
  const configured = settings.llmConfigured || settings.embeddings.configured;

  const toggle = async () => {
    const turnOff = settings.enabled;
    const ok = await confirm(
      turnOff
        ? { title: "KI ausschalten?", description: "Es gehen keine Daten mehr an KI-Anbieter: keine Analysen, keine semantische Suche, kein Suchindex. Vorhandene Analysen bleiben sichtbar.", confirmLabel: "KI ausschalten" }
        : { title: "KI einschalten?", description: "Neue Tickets werden (sofern eingestellt) analysiert, Tickets und Wissensartikel kommen in den KI-Suchindex – jeweils nur für Kunden, deren KI-Verarbeitung erlaubt ist.", confirmLabel: "KI einschalten" },
    );
    if (ok) save({ enabled: !turnOff }, turnOff ? "KI ausgeschaltet" : "KI eingeschaltet");
  };

  const saveBudget = (e: React.FormEvent) => {
    e.preventDefault();
    const text = budget.trim();
    const cents = text ? Math.round(Number(text.replace(/\./g, "").replace(",", ".")) * 100) : null;
    if (cents !== null && (!Number.isFinite(cents) || cents < 1)) return toast.error("Bitte ein Budget größer als 0 angeben oder das Feld leeren (ohne Grenze).");
    save({ monthlyBudgetCents: cents, currency: currency as "EUR" | "USD" }, "Budget gespeichert");
  };

  return (
    <Panel title="KI" description="Hauptschalter, automatische Analyse und Monatsbudget. Ohne Einschalten gehen keinerlei Daten an KI-Anbieter.">
      {!settings.encryptionConfigured ? (
        <div role="alert" className="m-3 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-[12px] text-danger">
          Auf dem Server fehlt <code className={code}>SETTINGS_ENCRYPTION_KEY</code> – ohne ihn lassen sich keine Zugangsdaten speichern (siehe <code className={code}>docs/AI.md</code>).
        </div>
      ) : null}
      {settings.budget.reached ? (
        <div role="alert" className="m-3 rounded-md border border-warn/40 bg-warn-soft px-3 py-2 text-[12px] text-warn" data-testid="ai-budget-reached">
          Das Monatsbudget ist erreicht ({formatCostMicros(settings.budget.spentMicros, settings.currency)} von {formatCostMicros((settings.budget.limitCents ?? 0) * 10_000, settings.currency)}). Alle KI-Aufrufe ruhen bis zum Monatsende oder bis das Budget erhöht wird.
        </div>
      ) : null}
      {unpriced.length > 0 && settings.enabled ? (
        <div role="alert" className="m-3 rounded-md border border-warn/40 bg-warn-soft px-3 py-2 text-[12px] text-warn" data-testid="ai-unpriced-warning">
          Für {unpriced.length === 1 ? "das Modell" : "die Modelle"} {unpriced.map((p) => `„${p.model}“`).join(", ")} ist kein Preis hinterlegt. Diese Aufrufe gelten als „Kosten unbekannt“ und zählen{" "}
          <strong>nicht gegen das Monatsbudget</strong> – die Budgetgrenze schützt dafür nicht. Bitte unten im Abschnitt „Preise“ eintragen.
        </div>
      ) : null}
      <dl className={dl}>
        <dt>KI-Funktionen</dt>
        <dd className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className={cn("inline-flex h-5 items-center rounded px-1.5 text-[11px] font-medium", settings.enabled ? "bg-ok-soft text-ok" : "bg-surface-2 text-ink-2")} data-testid="ai-enabled-state">
            {settings.enabled ? "Eingeschaltet" : "Ausgeschaltet"}
          </span>
          <Button size="sm" disabled={update.isPending || (!settings.enabled && !configured)} onClick={toggle}>
            {settings.enabled ? "KI ausschalten" : "KI einschalten"}
          </Button>
          {!configured ? <span className="text-[12px] text-ink-3">Zuerst unten ein Sprachmodell oder Azure OpenAI einrichten.</span> : null}
        </dd>
        <dt>Automatische Analyse</dt>
        <dd className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="text-ink-2">{settings.autoAnalysis ? "Neue Tickets werden automatisch analysiert." : "Nur von Hand („Analyse ausführen“ im Ticket)."}</span>
          <Button size="sm" disabled={update.isPending} onClick={() => save({ autoAnalysis: !settings.autoAnalysis }, settings.autoAnalysis ? "Automatische Analyse ausgeschaltet" : "Automatische Analyse eingeschaltet")}>
            {settings.autoAnalysis ? "Automatik ausschalten" : "Automatik einschalten"}
          </Button>
        </dd>
        <dt>Antwortentwürfe vorab</dt>
        <dd className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="text-ink-2" data-testid="ai-prepare-drafts-state">
            {settings.prepareDrafts ? "Zu jeder neuen Kundennachricht liegt beim Öffnen ein Entwurf bereit (ein KI-Aufruf je Nachricht)." : "Entwürfe nur auf Knopfdruck („Entwurf mit KI“)."}
          </span>
          <Button size="sm" disabled={update.isPending} onClick={() => save({ prepareDrafts: !settings.prepareDrafts }, settings.prepareDrafts ? "Entwürfe vorab ausgeschaltet" : "Entwürfe vorab eingeschaltet")}>
            {settings.prepareDrafts ? "Vorab-Entwürfe ausschalten" : "Vorab-Entwürfe einschalten"}
          </Button>
        </dd>
        <dt>Verbrauch {settings.budget.month}</dt>
        <dd className="tnum" data-testid="ai-month-spend">
          {formatCostMicros(settings.budget.spentMicros, settings.currency)}
          {settings.budget.limitCents !== null ? ` von ${formatCostMicros(settings.budget.limitCents * 10_000, settings.currency)}` : " (ohne Budgetgrenze)"}
        </dd>
        <dt>Monatsbudget</dt>
        <dd>
          <form onSubmit={saveBudget} className="flex flex-wrap items-center gap-2">
            <Input aria-label="Monatsbudget" value={budget} onChange={(e) => setBudget(e.target.value)} inputMode="decimal" placeholder="ohne Grenze" className="w-32" />
            <NativeSelect aria-label="Währung" value={currency} onChange={(e) => setCurrency(e.target.value)} className="w-24">
              <option value="EUR">EUR</option>
              <option value="USD">USD</option>
            </NativeSelect>
            <Button type="submit" size="sm" disabled={update.isPending}>
              Budget speichern
            </Button>
          </form>
          <p className="mt-1 text-[12px] text-ink-3">Ist es erreicht, ruhen alle KI-Aufrufe (auch von Hand) bis zum Monatsende. Aufrufe ohne hinterlegten Preis zählen nicht mit. Die Währung gilt auch für die Preise.</p>
        </dd>
      </dl>
    </Panel>
  );
}

// ───────────── Sprachmodell ─────────────

function LlmPanel({ settings }: { settings: AiSettingsDto }) {
  const { update, save } = useSave();
  const test = useTestAi();
  const [tested, setTested] = React.useState<{ result: AiTestResultDto; at: Date } | null>(null);
  const [form, setForm] = React.useState({
    provider: (settings.llmProvider ?? "BEDROCK") as "BEDROCK" | "ANTHROPIC" | "AZURE_OPENAI",
    region: settings.bedrock.region,
    bedrockModelId: settings.bedrock.modelId ?? "",
    accessKeyId: "",
    secretAccessKey: "",
    anthropicModelId: settings.anthropic.modelId ?? "claude-sonnet-5-5",
    apiKey: "",
  });
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const patch: AiSettingsInput =
      form.provider === "AZURE_OPENAI"
        ? { llmProvider: "AZURE_OPENAI" }
        : form.provider === "BEDROCK"
        ? {
            llmProvider: "BEDROCK",
            bedrockRegion: form.region.trim(),
            bedrockModelId: form.bedrockModelId.trim() || null,
            ...(form.accessKeyId.trim() ? { bedrockAccessKeyId: form.accessKeyId.trim() } : {}),
            ...(form.secretAccessKey.trim() ? { bedrockSecretAccessKey: form.secretAccessKey.trim() } : {}),
          }
        : { llmProvider: "ANTHROPIC", anthropicModelId: form.anthropicModelId.trim() || null, ...(form.apiKey.trim() ? { anthropicApiKey: form.apiKey.trim() } : {}) };
    save(patch, "Sprachmodell gespeichert", () => set({ accessKeyId: "", secretAccessKey: "", apiKey: "" }));
  };

  return (
    <Panel
      title="Sprachmodell"
      description="Für Ticket-Analyse, Copilot und Wissensentwürfe. Anbieter frei wählbar – mit unterschiedlichem Ort der Verarbeitung."
      action={
        <Button size="sm" disabled={!settings.llmConfigured || test.isPending} onClick={() => test.mutate("llm", { onSuccess: (result) => setTested({ result, at: new Date() }), onError: showError })}>
          {test.isPending ? "Verbindung wird getestet …" : "Verbindung testen"}
        </Button>
      }
    >
      <form onSubmit={submit}>
        <fieldset className="space-y-2 px-4 pt-3.5">
          <legend className="sr-only">Anbieter</legend>
          {(
            [
              ["BEDROCK", "Amazon Bedrock (EU)", "Claude über ein EU-Inferenzprofil, z. B. Region eu-central-1 (Frankfurt). Verarbeitung innerhalb der EU; AWS als Auftragsverarbeiter."],
              ["ANTHROPIC", "Anthropic API (USA)", "Claude direkt bei Anthropic. Verarbeitung in den USA – nur mit entsprechender Rechtsgrundlage (Auftragsverarbeitung, Drittlandtransfer) verwenden."],
              ["AZURE_OPENAI", "Azure OpenAI (EU-Datenzone)", "Ein GPT-Modell der eigenen Azure-OpenAI-Ressource, Bereitstellung vom Typ „Data Zone Standard“ (EU). Verarbeitung innerhalb der EU-Datenzone; Microsoft als Auftragsverarbeiter."],
            ] as const
          ).map(([value, label, hint]) => (
            <label key={value} className={cn("flex cursor-pointer gap-2.5 rounded-md border px-3 py-2", form.provider === value ? "border-accent bg-accent-soft/40" : "border-line")}>
              <input type="radio" name="llm-provider" value={value} checked={form.provider === value} onChange={() => set({ provider: value })} className="mt-1" />
              <span>
                <span className="font-medium">{label}</span>
                {settings.llmProvider === value ? <span className="ml-2 rounded bg-ok-soft px-1.5 text-[11px] font-medium text-ok">eingestellt</span> : null}
                <span className="block text-[12px] text-ink-3">{hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {form.provider === "AZURE_OPENAI" ? (
          <dl className={dl} data-testid="ai-azure-llm-state">
            <dt>Chat-Deployment</dt>
            <dd className="text-ink-2">
              {settings.embeddings.chatDeployment ? <code className={code}>{settings.embeddings.chatDeployment}</code> : "noch nicht hinterlegt"}
              <p className="mt-1 text-[12px] text-ink-3">
                Endpunkt, API-Schlüssel und Chat-Deployment stehen im Abschnitt „Azure OpenAI“ – dieselbe Ressource wie für die Embeddings.
                {!settings.embeddings.endpoint || !settings.embeddings.apiKey.stored ? " Dort fehlen noch Endpunkt oder Schlüssel." : ""}
              </p>
            </dd>
          </dl>
        ) : form.provider === "BEDROCK" ? (
          <dl className={dl}>
            <dt>
              <Label htmlFor="ai-region">Region</Label>
            </dt>
            <dd>
              <Input id="ai-region" value={form.region} onChange={(e) => set({ region: e.target.value })} className="w-48" />
            </dd>
            <dt>
              <Label htmlFor="ai-bedrock-model">Inferenzprofil / Modell</Label>
            </dt>
            <dd>
              <Input id="ai-bedrock-model" value={form.bedrockModelId} onChange={(e) => set({ bedrockModelId: e.target.value })} placeholder="eu.anthropic.…" className="font-mono sm:max-w-md" spellCheck={false} />
              <p className="mt-1 text-[12px] text-ink-3">Kennungen von EU-Inferenzprofilen beginnen mit <code className={code}>eu.anthropic.</code>; die Liste steht in der Bedrock-Konsole unter „Cross-region inference“.</p>
            </dd>
            <dt>
              <Label htmlFor="ai-access-key">Zugriffsschlüssel-ID</Label>
            </dt>
            <dd>
              <Input id="ai-access-key" type="password" autoComplete="off" spellCheck={false} value={form.accessKeyId} onChange={(e) => set({ accessKeyId: e.target.value })} placeholder="AKIA…" className="sm:max-w-md" disabled={!settings.encryptionConfigured} />
              <SecretState state={settings.bedrock.accessKeyId} testId="ai-bedrock-key-state" />
            </dd>
            <dt>
              <Label htmlFor="ai-secret-key">Geheimer Zugriffsschlüssel</Label>
            </dt>
            <dd>
              <Input id="ai-secret-key" type="password" autoComplete="off" spellCheck={false} value={form.secretAccessKey} onChange={(e) => set({ secretAccessKey: e.target.value })} className="sm:max-w-md" disabled={!settings.encryptionConfigured} />
              <SecretState state={settings.bedrock.secretAccessKey} />
            </dd>
          </dl>
        ) : (
          <dl className={dl}>
            <dt>
              <Label htmlFor="ai-anthropic-model">Modell</Label>
            </dt>
            <dd>
              <Input id="ai-anthropic-model" value={form.anthropicModelId} onChange={(e) => set({ anthropicModelId: e.target.value })} className="font-mono sm:max-w-md" spellCheck={false} />
              <p className="mt-1 text-[12px] text-ink-3">z. B. claude-sonnet-5-5, claude-haiku-5-5 oder claude-opus-5-5.</p>
            </dd>
            <dt>
              <Label htmlFor="ai-anthropic-key">API-Schlüssel</Label>
            </dt>
            <dd>
              <Input id="ai-anthropic-key" type="password" autoComplete="off" spellCheck={false} value={form.apiKey} onChange={(e) => set({ apiKey: e.target.value })} placeholder="sk-ant-…" className="sm:max-w-md" disabled={!settings.encryptionConfigured} />
              <SecretState state={settings.anthropic.apiKey} testId="ai-anthropic-key-state" />
            </dd>
          </dl>
        )}
        <div className="flex flex-wrap items-center gap-2 px-4 pb-3.5">
          <Button type="submit" variant="primary" disabled={update.isPending || !settings.encryptionConfigured}>
            Sprachmodell speichern
          </Button>
          <span className="text-[12px] text-ink-3">Schlüssel werden verschlüsselt gespeichert und nie wieder angezeigt.</span>
        </div>
      </form>
      {tested ? <TestResult result={tested.result} at={tested.at} label="Ergebnis des Verbindungstests (Sprachmodell)" /> : null}
    </Panel>
  );
}

// ───────────── Azure OpenAI (Embeddings und Chat) ─────────────

function AzurePanel({ settings }: { settings: AiSettingsDto }) {
  const { update, save } = useSave();
  const test = useTestAi();
  const reindex = useReindexAi();
  const confirm = useConfirm();
  const [tested, setTested] = React.useState<{ result: AiTestResultDto; at: Date } | null>(null);
  const e = settings.embeddings;
  const [form, setForm] = React.useState({ endpoint: e.endpoint ?? "", chatDeployment: e.chatDeployment ?? "", deployment: e.deployment ?? "text-embedding-3-small", apiVersion: e.apiVersion ?? "2024-10-21", apiKey: "" });
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const submit = (ev: React.FormEvent) => {
    ev.preventDefault();
    save(
      {
        embeddingEndpoint: form.endpoint.trim() || null,
        azureChatDeployment: form.chatDeployment.trim() || null,
        embeddingDeployment: form.deployment.trim() || null,
        embeddingApiVersion: form.apiVersion.trim() || null,
        ...(form.apiKey.trim() ? { embeddingApiKey: form.apiKey.trim() } : {}),
      },
      "Azure OpenAI gespeichert",
      () => set({ apiKey: "" }),
    );
  };
  const index = settings.index;
  return (
    <Panel
      title="Azure OpenAI"
      description="Eine Ressource in einer EU-Region, Bereitstellungen vom Typ „Data Zone Standard“ (EU): Embeddings für „Ähnliche Tickets & Wissen“, die semantische Suche und den Kontext der Analyse – und, wenn oben gewählt, das Sprachmodell."
      action={
        <Button size="sm" disabled={!e.configured || test.isPending} onClick={() => test.mutate("embeddings", { onSuccess: (result) => setTested({ result, at: new Date() }), onError: showError })}>
          {test.isPending ? "Embeddings werden getestet …" : "Embeddings testen"}
        </Button>
      }
    >
      <form onSubmit={submit}>
        <dl className={dl}>
          <dt>
            <Label htmlFor="ai-endpoint">Endpunkt</Label>
          </dt>
          <dd>
            <Input id="ai-endpoint" value={form.endpoint} onChange={(ev) => set({ endpoint: ev.target.value })} placeholder="https://<ressource>.openai.azure.com" className="font-mono sm:max-w-md" spellCheck={false} />
          </dd>
          <dt>
            <Label htmlFor="ai-azure-key">API-Schlüssel</Label>
          </dt>
          <dd>
            <Input id="ai-azure-key" type="password" autoComplete="off" spellCheck={false} value={form.apiKey} onChange={(ev) => set({ apiKey: ev.target.value })} className="sm:max-w-md" disabled={!settings.encryptionConfigured} />
            <SecretState state={e.apiKey} testId="ai-azure-key-state" />
          </dd>
          <dt>
            <Label htmlFor="ai-chat-deployment">Chat-Deployment</Label>
          </dt>
          <dd>
            <Input id="ai-chat-deployment" value={form.chatDeployment} onChange={(ev) => set({ chatDeployment: ev.target.value })} placeholder="nur für Azure OpenAI als Sprachmodell" className="font-mono sm:max-w-xs" spellCheck={false} />
            <p className="mt-1 text-[12px] text-ink-3">Name der Bereitstellung eines Chat-Modells (GPT). Wird nur verwendet, wenn oben „Azure OpenAI (EU-Datenzone)“ als Sprachmodell gewählt ist.</p>
          </dd>
          <dt>
            <Label htmlFor="ai-deployment">Embedding-Deployment</Label>
          </dt>
          <dd>
            <Input id="ai-deployment" value={form.deployment} onChange={(ev) => set({ deployment: ev.target.value })} className="font-mono sm:max-w-xs" spellCheck={false} />
            <p className="mt-1 text-[12px] text-ink-3">Name der Bereitstellung des Modells text-embedding-3-small ({e.dimensions} Dimensionen – durch die Datenbank festgelegt).</p>
          </dd>
          <dt>
            <Label htmlFor="ai-api-version">API-Version</Label>
          </dt>
          <dd>
            <Input id="ai-api-version" value={form.apiVersion} onChange={(ev) => set({ apiVersion: ev.target.value })} className="font-mono sm:max-w-xs" spellCheck={false} />
            <p className="mt-1 text-[12px] text-ink-3">Nur für die Embeddings. Das Sprachmodell nutzt die v1-API von Azure OpenAI ohne API-Version.</p>
          </dd>
          <dt>KI-Suchindex</dt>
          <dd className="flex flex-wrap items-center gap-x-3 gap-y-1.5" data-testid="ai-index-state">
            <span className="tnum text-ink-2">
              {number.format(index.embedded)} von {number.format(index.documents)} Einträgen (Tickets, Wissensartikel) eingebettet
              {index.pending ? `, ${number.format(index.pending)} ausstehend` : ""}
              {index.excluded ? `, ${number.format(index.excluded)} ausgeschlossen (KI-Verarbeitung des Kunden ausgeschaltet)` : ""}
            </span>
            <Button
              size="sm"
              disabled={!e.configured || reindex.isPending}
              onClick={async () => {
                const ok = await confirm({ title: "Suchindex neu aufbauen?", description: "Alle Tickets und Wissensartikel werden erneut an Azure OpenAI übermittelt und eingebettet (Kunden mit ausgeschalteter KI-Verarbeitung ausgenommen). Das verursacht Kosten.", confirmLabel: "Neu aufbauen" });
                if (ok) reindex.mutate(undefined, { onSuccess: (r) => toast.success(`${r.marked} Einträge vorgemerkt – der Hintergrunddienst arbeitet sie ab`), onError: showError });
              }}
            >
              Index neu aufbauen
            </Button>
          </dd>
        </dl>
        <div className="px-4 pb-3.5">
          <Button type="submit" variant="primary" disabled={update.isPending || !settings.encryptionConfigured}>
            Azure OpenAI speichern
          </Button>
        </div>
      </form>
      {tested ? <TestResult result={tested.result} at={tested.at} label="Ergebnis des Verbindungstests (Azure OpenAI)" /> : null}
    </Panel>
  );
}

// ───────────── Preise ─────────────

function PricesPanel({ settings }: { settings: AiSettingsDto }) {
  const update = useUpdateAiPrices();
  const key = (p: { provider: string; model: string }) => `${p.provider}:${p.model}`;
  const [values, setValues] = React.useState<Record<string, { input: string; output: string }>>(() =>
    Object.fromEntries(settings.prices.map((p) => [key(p), { input: p.inputPer1M === null ? "" : formatPrice(p.inputPer1M), output: p.outputPer1M === null ? "" : formatPrice(p.outputPer1M) }])),
  );
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const prices = [];
    for (const p of settings.prices) {
      const v = values[key(p)] ?? { input: "", output: "" };
      if (!v.input.trim() && !v.output.trim()) continue;
      const input = parsePrice(v.input || "0");
      const output = parsePrice(v.output || "0");
      if (input === null || output === null) return toast.error(`Ungültiger Preis für ${p.model}: Zahl mit höchstens vier Nachkommastellen, z. B. 3,00.`);
      prices.push({ provider: p.provider, model: p.model, inputPer1M: input, outputPer1M: output });
    }
    update.mutate({ prices }, { onSuccess: () => toast.success("Preise gespeichert"), onError: showError });
  };
  return (
    <Panel title="Preise" description={`Je 1 Mio. Token in ${settings.currency}, wie im Vertrag bzw. der Preisliste des Anbieters. Ohne Preis sind die Kosten „unbekannt“ und zählen nicht gegen das Budget.`}>
      {settings.prices.length === 0 ? (
        <p className="px-4 py-3.5 text-ink-3">Noch kein Modell eingerichtet – Preise lassen sich eintragen, sobald ein Sprachmodell oder ein Deployment hinterlegt ist.</p>
      ) : (
        <form onSubmit={submit}>
          <table className="w-full min-w-[560px] border-collapse text-left">
            <thead>
              <tr className={headRow}>
                <th className={cn(th, "pl-4")}>Modell</th>
                <th className={th}>Anbieter</th>
                <th className={th}>Eingabe je 1 Mio. Token</th>
                <th className={th}>Ausgabe je 1 Mio. Token</th>
              </tr>
            </thead>
            <tbody>
              {settings.prices.map((p) => {
                const k = key(p);
                const v = values[k] ?? { input: "", output: "" };
                return (
                  <tr key={k} className={bodyRow}>
                    <td className="pl-4 font-mono text-[12px]">
                      {p.model}
                      {!p.configured ? <span className="ml-1.5 font-sans text-[11px] text-ink-3">(nicht mehr eingestellt)</span> : null}
                    </td>
                    <td className="text-ink-2">{AI_PROVIDER_LABEL[p.provider] ?? p.provider}</td>
                    <td>
                      <Input aria-label={`Eingabepreis ${p.model}`} value={v.input} onChange={(e) => setValues({ ...values, [k]: { ...v, input: e.target.value } })} inputMode="decimal" placeholder="kein Preis" className="w-28" />
                    </td>
                    <td>
                      <Input aria-label={`Ausgabepreis ${p.model}`} value={v.output} onChange={(e) => setValues({ ...values, [k]: { ...v, output: e.target.value } })} inputMode="decimal" placeholder={p.provider === "AZURE_OPENAI" ? "0" : "kein Preis"} className="w-28" />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="px-4 py-3">
            <Button type="submit" variant="primary" disabled={update.isPending}>
              Preise speichern
            </Button>
          </div>
        </form>
      )}
    </Panel>
  );
}

// ───────────── Kostenübersicht ─────────────

type CostRow = { key: string; name: React.ReactNode; calls: number; inputTokens: number; outputTokens: number; costMicros: number; unpricedCalls: number };

function CostTable({ label, rows, money }: { label: string; rows: CostRow[]; money: (micros: number) => string }) {
  return (
    <table className="w-full min-w-[560px] border-collapse text-left" aria-label={label}>
      <thead>
        <tr className={headRow}>
          <th className={cn(th, "pl-4")}>{label}</th>
          <th className={cn(th, "text-right")}>Aufrufe</th>
          <th className={cn(th, "text-right")}>Token (ein / aus)</th>
          <th className={cn(th, "pr-4 text-right")}>Kosten</th>
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 ? (
          <tr className={bodyRow}>
            <td colSpan={4} className="pl-4 text-ink-3">
              Keine Aufrufe.
            </td>
          </tr>
        ) : (
          rows.map((r) => (
            <tr key={r.key} className={bodyRow}>
              <td className="pl-4">{r.name}</td>
              <td className="tnum text-right">{number.format(r.calls)}</td>
              <td className="tnum text-right text-ink-2">
                {number.format(r.inputTokens)} / {number.format(r.outputTokens)}
              </td>
              <td className="tnum pr-4 text-right">
                {money(r.costMicros)}
                {r.unpricedCalls ? <span className="block text-[11px] text-ink-3">{r.unpricedCalls} ohne Preis</span> : null}
              </td>
            </tr>
          ))
        )}
      </tbody>
    </table>
  );
}

function CostPanel({ settings }: { settings: AiSettingsDto }) {
  const [month, setMonth] = React.useState(settings.budget.month);
  const costs = useAiCosts(month);
  const data = costs.data;
  const money = (micros: number) => formatCostMicros(micros, data?.currency ?? settings.currency);
  return (
    <Panel
      title="Kostenübersicht"
      description="Alle Aufrufe der KI-Anbieter – ohne Inhalte, mit Token und Kosten nach den hinterlegten Preisen."
      action={
        <NativeSelect aria-label="Monat" value={month} onChange={(e) => setMonth(e.target.value)} className="w-36">
          {(data?.months ?? [{ month: settings.budget.month }]).map((m) => (
            <option key={m.month} value={m.month}>
              {m.month}
            </option>
          ))}
        </NativeSelect>
      }
    >
      <ErrorNote error={costs.error} className="m-3" />
      {data ? (
        <div data-testid="ai-costs">
          <div className="grid grid-cols-2 gap-px border-b border-line bg-line sm:grid-cols-4">
            {[
              ["Aufrufe", number.format(data.totals.calls), data.totals.errors ? `${data.totals.errors} fehlgeschlagen` : ""],
              ["Eingabe-Token", number.format(data.totals.inputTokens), ""],
              ["Ausgabe-Token", number.format(data.totals.outputTokens), ""],
              ["Kosten", money(data.totals.costMicros), data.totals.unpricedCalls ? `${data.totals.unpricedCalls} Aufrufe ohne Preis` : data.budget !== null ? `Budget ${money(data.budget * 10_000)}` : ""],
            ].map(([label, value, hint]) => (
              <div key={label} className="bg-surface px-4 py-2.5">
                <p className="text-[12px] text-ink-3">{label}</p>
                <p className="tnum text-[18px] font-semibold" data-testid={`ai-total-${label}`}>
                  {value}
                </p>
                {hint ? <p className="text-[11px] text-ink-3">{hint}</p> : null}
              </div>
            ))}
          </div>
          <CostTable money={money} label="Zweck" rows={data.byPurpose.map((r) => ({ ...r, key: r.purpose, name: AI_PURPOSE_LABEL[r.purpose] ?? r.purpose }))} />
          <div className="border-t border-line" />
          <CostTable money={money} label="Modell" rows={data.byModel.map((r) => ({ ...r, key: `${r.provider}:${r.model}`, name: <span><span className="font-mono text-[12px]">{r.model}</span> <span className="text-[11px] text-ink-3">{AI_PROVIDER_LABEL[r.provider] ?? r.provider}</span></span> }))} />
          <div className="border-t border-line" />
          <CostTable money={money} label="Kunden mit den meisten Kosten" rows={data.topCustomers.map((r) => ({ ...r, key: r.organizationId, name: r.name }))} />
          <div className="border-t border-line px-4 py-3">
            <h3 className="mb-1.5 text-[12px] font-medium text-ink-3">Letzte zwölf Monate</h3>
            <ul className="grid grid-cols-2 gap-x-6 gap-y-0.5 text-[12px] sm:grid-cols-4">
              {data.months.map((m) => (
                <li key={m.month} className="flex justify-between gap-2">
                  <span className="text-ink-2">{m.month}</span>
                  <span className="tnum">{m.calls ? `${number.format(m.calls)} · ${money(m.costMicros)}` : "–"}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : (
        <Skeleton className="m-4 h-24" />
      )}
    </Panel>
  );
}

function HelpPanel() {
  return (
    <Panel title="Einrichtung und Datenschutz" description="Ausführlich in docs/AI.md.">
      <ul className="max-w-3xl list-disc space-y-1.5 py-3.5 pr-4 pl-9 text-[12px] text-ink-2">
        <li>
          <span className="font-medium text-ink">Amazon Bedrock:</span> AWS-Konto, in Bedrock (Region eu-central-1) den Zugriff auf das Claude-Modell freischalten, IAM-Benutzer nur mit{" "}
          <code className={code}>bedrock:InvokeModel</code> auf das EU-Inferenzprofil, dessen Zugriffsschlüssel hier eintragen.
        </li>
        <li>
          <span className="font-medium text-ink">Anthropic API:</span> API-Schlüssel in der Anthropic Console erzeugen. Verarbeitung in den USA.
        </li>
        <li>
          <span className="font-medium text-ink">Azure OpenAI:</span> Ressource in einer EU-Region (z. B. Germany West Central oder Sweden Central) mit einer Bereitstellung von text-embedding-3-small und – für Azure OpenAI als Sprachmodell – einer Bereitstellung eines Chat-Modells, beide vom Typ „Data Zone Standard“ (EU).
        </li>
        <li>Mit jedem Anbieter einen Auftragsverarbeitungsvertrag abschließen. Kunden, deren Daten nicht an KI-Anbieter gehen dürfen, auf der Kundenseite unter „KI-Verarbeitung“ ausschließen.</li>
        <li>Die KI macht nur Vorschläge: Sie sendet keine E-Mails, bucht keine Zeiten und ändert nichts, was nicht ein Mitarbeiter übernimmt.</li>
      </ul>
    </Panel>
  );
}

/** Verwaltung → KI. */
export function AiTab() {
  const settings = useAiSettings();
  return (
    <div className="space-y-5">
      <ErrorNote error={settings.error} />
      {settings.isLoading ? <Skeleton className="h-40" /> : null}
      {settings.data ? (
        <>
          <StatusPanel settings={settings.data} />
          <LlmPanel key={`llm-${settings.data.llmProvider}-${settings.data.bedrock.modelId}-${settings.data.anthropic.modelId}`} settings={settings.data} />
          <AzurePanel key={`azure-${settings.data.embeddings.endpoint}-${settings.data.embeddings.deployment}-${settings.data.embeddings.chatDeployment}`} settings={settings.data} />
          <PricesPanel key={`prices-${settings.data.prices.map((p) => `${p.model}:${p.inputPer1M}:${p.outputPer1M}`).join("|")}`} settings={settings.data} />
          <CostPanel settings={settings.data} />
        </>
      ) : null}
      <HelpPanel />
    </div>
  );
}
