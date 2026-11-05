"use client";

import { AlertTriangle, Check, CircleSlash, FlaskConical, Minus, Plus, Trash2, X } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { RichTextEditor } from "@/components/common/editor";
import { Picker } from "@/components/common/picker";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input, NativeSelect, Textarea } from "@/components/ui/input";
import { ErrorNote } from "@/components/ui/misc";
import type { AutomationTrigger, TicketChannel, TicketPriority, TicketStatus } from "@/generated/prisma/enums";
import { useRuleOptions, useSaveRule, useTestRule, type RuleDto, type RuleOptionsDto, type RuleTestDto } from "@/lib/client/automation";
import { formatDateTime } from "@/lib/format";
import { CHANNEL_LABEL, PRIORITY_LABEL, PRIORITY_ORDER, STATUS_LABEL, STATUS_ORDER } from "@/lib/labels";
import { cn } from "@/lib/utils";
import {
  ACTION_LABEL,
  ASSIGN_MODE_LABEL,
  AUTOMATION_PLACEHOLDERS,
  CONDITION_FIELD_LABEL,
  CONDITION_OPS,
  describeCondition,
  TIME_KIND_LABEL,
  TRIGGER_HINT,
  TRIGGER_LABEL,
  UNIT_LABEL,
  type NameLookup,
} from "@/modules/automation/labels";
import { DURATION_UNITS, RULE_STATUSES, TIME_STATUSES, UPDATE_FIELDS, type Condition, type RuleAction, type RuleInput, type TimeTrigger } from "@/modules/automation/schemas";

/**
 * Regel-Editor (Verwaltung → „Regeln“): Auslöser, Bedingungen (alle / mindestens eine), Aktionen und „Testen“ gegen ein
 * vorhandenes Ticket. Aktionen mit Wirkung nach außen (E-Mail an den Kunden) und „Gelöst“ brauchen eine sichtbare,
 * ausdrückliche Freigabe in der Regel selbst.
 */

const TRIGGERS: AutomationTrigger[] = ["TICKET_CREATED", "TICKET_UPDATED", "CUSTOMER_MESSAGE", "TIME_ELAPSED"];
const CHANNELS: TicketChannel[] = ["MANUAL", "PHONE", "EMAIL", "API", "PORTAL"];
const FIELD_ORDER: Condition["field"][] = ["subject", "text", "organization", "vip", "contactEmail", "channel", "status", "priority", "category", "tags", "assignee", "contract", "businessHours"];
const ACTION_ORDER: RuleAction["type"][] = ["SET_PRIORITY", "SET_CATEGORY", "ADD_TAGS", "REMOVE_TAGS", "ASSIGN", "SET_STATUS", "ADD_NOTE", "NOTIFY", "EMAIL_CUSTOMER"];
const UPDATE_FIELD_LABEL: Record<(typeof UPDATE_FIELDS)[number], string> = {
  status: "Status",
  priority: "Priorität",
  assigneeId: "Bearbeiter",
  categoryId: "Kategorie",
  tags: "Tags",
  contactId: "Ansprechpartner",
  contractId: "Supportvertrag",
  dueAt: "Fälligkeit",
  followUpAt: "Wiedervorlage",
  subject: "Betreff",
};

type RuleForm = {
  name: string;
  description: string;
  isActive: boolean;
  trigger: AutomationTrigger;
  fields: (typeof UPDATE_FIELDS)[number][];
  time: TimeTrigger;
  all: Condition[];
  any: Condition[];
  actions: RuleAction[];
  allowCustomerEmail: boolean;
  allowAutoSolve: boolean;
};

function initialForm(rule?: RuleDto): RuleForm {
  const config = (rule?.triggerConfig ?? {}) as { fields?: RuleForm["fields"]; time?: TimeTrigger };
  const conditions = (rule?.conditions ?? { all: [], any: [] }) as { all: Condition[]; any: Condition[] };
  return {
    name: rule?.name ?? "",
    description: rule?.description ?? "",
    isActive: rule?.isActive ?? false,
    trigger: rule?.trigger ?? "TICKET_CREATED",
    fields: config.fields ?? [],
    time: config.time ?? { kind: "STATUS_SINCE", status: "PENDING", amount: 3, unit: "BUSINESS_DAYS" },
    all: conditions.all ?? [],
    any: conditions.any ?? [],
    actions: (rule?.actions as RuleAction[] | undefined) ?? [{ type: "SET_PRIORITY", priority: "HIGH" }],
    allowCustomerEmail: rule?.allowCustomerEmail ?? false,
    allowAutoSolve: rule?.allowAutoSolve ?? false,
  };
}

export function toRuleInput(form: RuleForm): RuleInput {
  return {
    name: form.name.trim(),
    description: form.description.trim() || null,
    isActive: form.isActive,
    trigger: form.trigger,
    triggerConfig: form.trigger === "TICKET_UPDATED" ? { fields: form.fields } : form.trigger === "TIME_ELAPSED" ? { time: form.time } : {},
    conditions: { all: form.all, any: form.any },
    actions: form.actions,
    allowCustomerEmail: form.allowCustomerEmail,
    allowAutoSolve: form.allowAutoSolve,
  };
}

export function nameLookup(options: RuleOptionsDto | undefined): NameLookup {
  return {
    organizations: new Map(options?.organizations.map((o) => [o.id, o.name])),
    categories: new Map(options?.categories.map((c) => [c.id, c.name])),
    users: new Map(options?.users.map((u) => [u.id, u.name])),
    slaPolicies: new Map(options?.slaPolicies.map((p) => [p.id, p.name])),
    templates: new Map(options?.templates.map((t) => [t.id, t.name])),
  };
}

// ───────────────────────────── Bausteine ─────────────────────────────

/** Eingabe einer Liste (Begriffe, Tags, Adressen) als kommagetrennter Text – der Text bleibt beim Tippen unverändert. */
function ListInput({ values, onChange, label, placeholder, lowercase }: { values: string[]; onChange: (values: string[]) => void; label: string; placeholder: string; lowercase?: boolean }) {
  const [text, setText] = React.useState(values.join(", "));
  return (
    <Input
      aria-label={label}
      value={text}
      placeholder={placeholder}
      onChange={(e) => {
        setText(e.target.value);
        const next = e.target.value.split(/[,;\n]/).map((v) => v.trim()).filter(Boolean);
        onChange(lowercase ? next.map((v) => v.toLowerCase()) : next);
      }}
      className="min-w-0"
    />
  );
}

function defaultCondition(field: Condition["field"]): Condition {
  switch (field) {
    case "organization":
      return { field, op: "in", values: [] };
    case "contactEmail":
      return { field, op: "domain_any", values: [] };
    case "subject":
    case "text":
      return { field, op: "contains_any", values: [] };
    case "channel":
      return { field, op: "in", values: ["EMAIL"] };
    case "status":
      return { field, op: "in", values: ["NEW"] };
    case "priority":
      return { field, op: "in", values: ["URGENT"] };
    case "category":
      return { field, op: "in", values: [] };
    case "tags":
      return { field, op: "has_any", values: [] };
    case "assignee":
      return { field, op: "empty", values: [] };
    case "contract":
      return { field, op: "exists", values: [] };
    case "businessHours":
      return { field, op: "is", value: false };
    case "vip":
      return { field, op: "is", value: true };
  }
}

function ConditionValue({ condition, onChange, options }: { condition: Condition; onChange: (c: Condition) => void; options: RuleOptionsDto | undefined }) {
  const c = condition;
  const label = `Werte für „${CONDITION_FIELD_LABEL[c.field]}“`;
  switch (c.field) {
    case "organization":
      return <Picker multiple label={label} placeholder="Kunden wählen" options={options?.organizations.map((o) => ({ value: o.id, label: o.name, hint: o.isActive ? undefined : "inaktiv" })) ?? []} value={c.values} onChange={(values) => onChange({ ...c, values })} />;
    case "contactEmail":
      return c.op === "missing" ? null : <ListInput key={c.op} label={label} values={c.values} onChange={(values) => onChange({ ...c, values })} placeholder={c.op === "domain_any" ? "beispiel.de, kunde.com" : "name@beispiel.de"} lowercase />;
    case "subject":
    case "text":
      return <ListInput label={label} values={c.values} onChange={(values) => onChange({ ...c, values })} placeholder="System steht, Produktionsstillstand" />;
    case "channel":
      return <Picker multiple label={label} options={CHANNELS.map((v) => ({ value: v, label: CHANNEL_LABEL[v] }))} value={c.values} onChange={(values) => onChange({ ...c, values: values as TicketChannel[] })} />;
    case "status":
      return <Picker multiple label={label} options={STATUS_ORDER.map((v) => ({ value: v, label: STATUS_LABEL[v] }))} value={c.values} onChange={(values) => onChange({ ...c, values: values as TicketStatus[] })} />;
    case "priority":
      return <Picker multiple label={label} options={[...PRIORITY_ORDER].reverse().map((v) => ({ value: v, label: PRIORITY_LABEL[v] }))} value={c.values} onChange={(values) => onChange({ ...c, values: values as TicketPriority[] })} />;
    case "category":
      return <Picker multiple label={label} placeholder="Kategorien wählen" options={[{ value: "none", label: "Ohne Kategorie" }, ...(options?.categories.map((x) => ({ value: x.id, label: x.name })) ?? [])]} value={c.values} onChange={(values) => onChange({ ...c, values })} />;
    case "tags":
      return <ListInput label={label} values={c.values} onChange={(values) => onChange({ ...c, values })} placeholder="sap, schnittstelle" lowercase />;
    case "assignee":
      return c.op === "in" || c.op === "not_in" ? <Picker multiple label={label} placeholder="Mitarbeiter wählen" options={options?.users.map((u) => ({ value: u.id, label: u.name, hint: u.isActive ? undefined : "deaktiviert" })) ?? []} value={c.values} onChange={(values) => onChange({ ...c, values })} /> : null;
    case "contract":
      return c.op === "sla_in" ? <Picker multiple label={label} placeholder="SLA-Richtlinien wählen" options={options?.slaPolicies.map((p) => ({ value: p.id, label: p.name })) ?? []} value={c.values} onChange={(values) => onChange({ ...c, values })} /> : null;
    case "businessHours":
      return (
        <NativeSelect aria-label={label} value={String(c.value)} onChange={(e) => onChange({ ...c, value: e.target.value === "true" })}>
          <option value="true">innerhalb</option>
          <option value="false">außerhalb</option>
        </NativeSelect>
      );
    case "vip":
      return (
        <NativeSelect aria-label={label} value={String(c.value)} onChange={(e) => onChange({ ...c, value: e.target.value === "true" })}>
          <option value="true">ja</option>
          <option value="false">nein</option>
        </NativeSelect>
      );
  }
}

function ConditionRow({ condition, onChange, onRemove, options, result }: { condition: Condition; onChange: (c: Condition) => void; onRemove: () => void; options: RuleOptionsDto | undefined; result?: boolean }) {
  const ops = CONDITION_OPS[condition.field] as { op: string; label: string }[];
  return (
    <li className="grid grid-cols-[minmax(0,10rem)_minmax(0,11.5rem)_minmax(0,1fr)_auto] items-center gap-1.5 max-sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] max-sm:rounded-md max-sm:border max-sm:border-line max-sm:p-2" data-testid="condition-row">
      <NativeSelect aria-label="Feld" value={condition.field} onChange={(e) => onChange(defaultCondition(e.target.value as Condition["field"]))}>
        {FIELD_ORDER.map((f) => (
          <option key={f} value={f}>
            {CONDITION_FIELD_LABEL[f]}
          </option>
        ))}
      </NativeSelect>
      <NativeSelect aria-label="Vergleich" value={condition.op} onChange={(e) => onChange({ ...condition, op: e.target.value } as Condition)} disabled={ops.length === 1}>
        {ops.map((o) => (
          <option key={o.op} value={o.op}>
            {o.label}
          </option>
        ))}
      </NativeSelect>
      <div className="min-w-0 max-sm:order-last max-sm:col-span-3">
        <ConditionValue condition={condition} onChange={onChange} options={options} />
      </div>
      <div className="flex items-center gap-0.5 max-sm:col-start-3 max-sm:row-start-1">
        {result === undefined ? null : result ? <Check className="size-4 text-ok" aria-label="trifft zu" /> : <X className="size-4 text-danger" aria-label="trifft nicht zu" />}
        <Button variant="ghost" size="icon-sm" onClick={onRemove} aria-label="Bedingung entfernen">
          <Minus />
        </Button>
      </div>
    </li>
  );
}

function ConditionGroup({ title, hint, items, onChange, options, results }: { title: string; hint: string; items: Condition[]; onChange: (items: Condition[]) => void; options: RuleOptionsDto | undefined; results?: boolean[] }) {
  return (
    <fieldset className="rounded-lg border border-line p-3 max-sm:p-2">
      <legend className="px-1 font-semibold">{title}</legend>
      <p className="mb-2 text-[12px] text-ink-3">{hint}</p>
      <ul className="space-y-1.5">
        {items.map((c, i) => (
          <ConditionRow
            key={i}
            condition={c}
            options={options}
            result={results?.[i]}
            onChange={(next) => onChange(items.map((x, j) => (j === i ? next : x)))}
            onRemove={() => onChange(items.filter((_, j) => j !== i))}
          />
        ))}
      </ul>
      <Button variant="ghost" size="sm" className="mt-1.5" onClick={() => onChange([...items, defaultCondition("subject")])}>
        <Plus /> Bedingung
      </Button>
    </fieldset>
  );
}

function defaultAction(type: RuleAction["type"], options: RuleOptionsDto | undefined): RuleAction {
  switch (type) {
    case "SET_PRIORITY":
      return { type, priority: "HIGH" };
    case "SET_CATEGORY":
      return { type, categoryId: options?.categories.find((c) => c.isActive)?.id ?? null };
    case "ADD_TAGS":
    case "REMOVE_TAGS":
      return { type, tags: [] };
    case "ASSIGN":
      return { type, mode: "LEAST_OPEN", pool: [] };
    case "SET_STATUS":
      return { type, status: "OPEN" };
    case "ADD_NOTE":
      return { type, bodyHtml: "" };
    case "NOTIFY":
      return { type, recipients: "ASSIGNEE", userIds: [], message: "" };
    case "EMAIL_CUSTOMER":
      return { type, templateId: options?.templates.find((t) => t.isActive)?.id ?? "" };
  }
}

/** Deutlich sichtbarer Warnhinweis für Aktionen mit Wirkung nach außen. */
function Warning({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div role="note" className="mt-2 rounded-md border border-danger/40 bg-danger-soft px-3 py-2 text-[12px] text-ink">
      <p className="mb-1 flex items-center gap-1.5 font-semibold text-danger">
        <AlertTriangle className="size-4 shrink-0" /> {title}
      </p>
      {children}
    </div>
  );
}

function ActionEditor({ action, onChange, form, setForm, options }: { action: RuleAction; onChange: (a: RuleAction) => void; form: RuleForm; setForm: (patch: Partial<RuleForm>) => void; options: RuleOptionsDto | undefined }) {
  const users = options?.users.filter((u) => u.isActive).map((u) => ({ value: u.id, label: u.name })) ?? [];
  switch (action.type) {
    case "SET_PRIORITY":
      return (
        <NativeSelect aria-label="Priorität" value={action.priority} onChange={(e) => onChange({ ...action, priority: e.target.value as TicketPriority })}>
          {[...PRIORITY_ORDER].reverse().map((p) => (
            <option key={p} value={p}>
              {PRIORITY_LABEL[p]}
            </option>
          ))}
        </NativeSelect>
      );
    case "SET_CATEGORY":
      return (
        <NativeSelect aria-label="Kategorie" value={action.categoryId ?? ""} onChange={(e) => onChange({ ...action, categoryId: e.target.value || null })}>
          <option value="">Kategorie entfernen</option>
          {options?.categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </NativeSelect>
      );
    case "ADD_TAGS":
    case "REMOVE_TAGS":
      return <ListInput label="Tags" values={action.tags} onChange={(tags) => onChange({ ...action, tags })} placeholder="stillstand, erinnert" lowercase />;
    case "ASSIGN":
      return (
        <div className="grid gap-1.5 sm:grid-cols-2">
          <NativeSelect aria-label="Art der Zuweisung" value={action.mode} onChange={(e) => onChange({ ...action, mode: e.target.value as typeof action.mode })}>
            {(Object.keys(ASSIGN_MODE_LABEL) as (keyof typeof ASSIGN_MODE_LABEL)[]).map((m) => (
              <option key={m} value={m}>
                {ASSIGN_MODE_LABEL[m]}
              </option>
            ))}
          </NativeSelect>
          {action.mode === "USER" ? (
            <Picker label="Mitarbeiter" placeholder="Mitarbeiter wählen" options={users} value={action.userId ?? null} onChange={(v) => onChange({ ...action, userId: v ?? undefined })} />
          ) : action.mode === "UNASSIGN" ? null : (
            <Picker multiple label="Unter diesen Mitarbeitern" placeholder="Alle mit Zugriff auf den Kunden" options={users} value={action.pool} onChange={(pool) => onChange({ ...action, pool })} />
          )}
        </div>
      );
    case "SET_STATUS":
      return (
        <div>
          <NativeSelect aria-label="Status" value={action.status} onChange={(e) => onChange({ ...action, status: e.target.value as typeof action.status })}>
            {RULE_STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </NativeSelect>
          {action.status === "SOLVED" ? (
            <Warning title="Ticket automatisch lösen">
              <p>Nur möglich bei „Zeit seit … überschritten“ mit Status „Wartet auf Kunde“.</p>
              <label className="mt-1.5 flex items-center gap-2 font-medium">
                <Checkbox checked={form.allowAutoSolve} onChange={(e) => setForm({ allowAutoSolve: e.target.checked })} /> Ich erlaube dieser Regel, Tickets auf „Gelöst“ zu setzen
              </label>
            </Warning>
          ) : action.status === "CLOSED" ? (
            <Warning title="Ticket automatisch schließen">
              <p>Nur möglich bei „Zeit seit … überschritten“ mit Status „Wartet auf Kunde“ oder „Gelöst“. Geschlossene Tickets nehmen keine Antworten mehr an; eine neue Nachricht des Kunden eröffnet ein neues Ticket.</p>
              <label className="mt-1.5 flex items-center gap-2 font-medium">
                <Checkbox checked={form.allowAutoSolve} onChange={(e) => setForm({ allowAutoSolve: e.target.checked })} /> Ich erlaube dieser Regel, Tickets endgültig zu schließen
              </label>
            </Warning>
          ) : null}
        </div>
      );
    case "ADD_NOTE":
      return (
        <div>
          <div className="rounded-md border border-note-line bg-note">
            <RichTextEditor ariaLabel="Text der internen Notiz" initialHtml={action.bodyHtml} onChange={(bodyHtml) => onChange({ ...action, bodyHtml })} minHeight={60} placeholder="Interne Notiz – für den Kunden nie sichtbar" />
          </div>
          <p className="mt-1 text-[11px] text-ink-3">Platzhalter: {AUTOMATION_PLACEHOLDERS.join(" ")}</p>
        </div>
      );
    case "NOTIFY":
      return (
        <div className="grid gap-1.5 sm:grid-cols-2">
          <NativeSelect aria-label="Empfänger" value={action.recipients} onChange={(e) => onChange({ ...action, recipients: e.target.value as typeof action.recipients })}>
            <option value="ASSIGNEE">Bearbeiter (ohne: Administratoren)</option>
            <option value="USERS">Bestimmte Mitarbeiter</option>
          </NativeSelect>
          {action.recipients === "USERS" ? <Picker multiple label="Mitarbeiter" placeholder="Mitarbeiter wählen" options={users} value={action.userIds} onChange={(userIds) => onChange({ ...action, userIds })} /> : <span />}
          <Input aria-label="Text der Benachrichtigung" value={action.message} maxLength={200} onChange={(e) => onChange({ ...action, message: e.target.value })} placeholder="z. B. Dringendes Ticket von {{ticket.subject}}" className="sm:col-span-2" />
        </div>
      );
    case "EMAIL_CUSTOMER":
      return (
        <div>
          <NativeSelect aria-label="Antwortvorlage" value={action.templateId} onChange={(e) => onChange({ ...action, templateId: e.target.value })}>
            <option value="" disabled>
              Antwortvorlage wählen
            </option>
            {options?.templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
                {t.isActive ? "" : " (inaktiv)"}
              </option>
            ))}
          </NativeSelect>
          <Warning title="Diese Aktion sendet E-Mails an Kunden – ohne Prüfung durch einen Mitarbeiter">
            <ul className="ml-4 list-disc space-y-0.5">
              <li>nur an den Ansprechpartner des Tickets (nie an CC-Empfänger), mit Signatur über das Support-Postfach,</li>
              <li>höchstens einmal je Ticket und Zeitraum – und nie, wenn der Kunde inzwischen geantwortet hat,</li>
              <li>im Verlauf als „Automatisch gesendet (Regel „…“)“ sichtbar; nie für Tickets im Papierkorb.</li>
            </ul>
            <label className="mt-1.5 flex items-center gap-2 font-medium">
              <Checkbox checked={form.allowCustomerEmail} onChange={(e) => setForm({ allowCustomerEmail: e.target.checked })} /> Ich erlaube dieser Regel, E-Mails an Kunden zu senden
            </label>
            {!form.allowCustomerEmail ? <p className="mt-1 text-ink-2">Ohne diese Freigabe wird die Aktion übersprungen (im Protokoll sichtbar).</p> : null}
          </Warning>
        </div>
      );
  }
}

// ───────────────────────────── Testen ─────────────────────────────

const OUTCOME_LABEL = { apply: "würde ausgeführt", noop: "keine Änderung nötig", skip: "würde übersprungen" } as const;

function TestResult({ result }: { result: RuleTestDto }) {
  return (
    <div className="mt-2 space-y-2 text-[13px]" role="region" aria-label="Ergebnis des Tests">
      <p className={cn("flex items-start gap-1.5 font-semibold", result.wouldRun ? "text-ok" : "text-ink-2")}>
        {result.wouldRun ? <Check className="mt-0.5 size-4 shrink-0" /> : <CircleSlash className="mt-0.5 size-4 shrink-0" />}
        <span>
          #{result.ticket.number} {result.ticket.subject}: {result.wouldRun ? "Die Regel würde jetzt ausgeführt." : result.conditionsMatched ? "Bedingungen erfüllt – ausgeführt würde dennoch nicht." : "Die Bedingungen treffen nicht zu."}
        </span>
      </p>
      {result.time ? (
        <p className="text-[12px] text-ink-2">
          {result.time.anchor ? `Bezugspunkt: ${formatDateTime(result.time.anchor)} · fällig ab ${result.time.dueAt ? formatDateTime(result.time.dueAt) : "–"}` : "Kein Bezugspunkt."}
          {result.time.alreadyExecuted ? " · in diesem Zeitraum bereits ausgeführt" : ""}
        </p>
      ) : null}
      {result.notes.map((n) => (
        <p key={n} className="text-[12px] text-ink-2">
          {n}
        </p>
      ))}
      <ul className="space-y-0.5">
        {result.steps.map((s, i) => (
          <li key={i} className="flex items-start gap-1.5 text-[12px]">
            <span className={cn("mt-0.5 size-2 shrink-0 rounded-full", s.outcome === "apply" ? "bg-ok" : s.outcome === "skip" ? "bg-danger" : "bg-line-strong")} aria-hidden />
            <span>
              <span className="font-medium">{ACTION_LABEL[s.type]}</span> – {OUTCOME_LABEL[s.outcome]}: {s.detail}
            </span>
          </li>
        ))}
      </ul>
      <p className="text-[11px] text-ink-3">Der Test ändert nichts am Ticket und erscheint nicht im Protokoll.</p>
    </div>
  );
}

// ───────────────────────────── Editor ─────────────────────────────

export function RuleEditor({ rule, onClose }: { rule?: RuleDto; onClose: () => void }) {
  const options = useRuleOptions();
  const [form, setFormState] = React.useState(() => initialForm(rule));
  const setForm = (patch: Partial<RuleForm>) => setFormState((f) => ({ ...f, ...patch }));
  const save = useSaveRule();
  const test = useTestRule();
  const [testTicket, setTestTicket] = React.useState("");
  const lookup = React.useMemo(() => nameLookup(options.data), [options.data]);
  const results = test.data && !test.isPending ? test.data.conditions : undefined;
  const resultFor = (group: "all" | "any") => results?.filter((r) => r.group === group).map((r) => r.matched);
  // Ergebnisse gelten nur für den getesteten Stand.
  React.useEffect(() => test.reset(), [form]); // eslint-disable-line react-hooks/exhaustive-deps

  const setAction = (i: number, next: RuleAction) => setForm({ actions: form.actions.map((a, j) => (j === i ? next : a)) });
  const usedTypes = new Set(form.actions.map((a) => a.type));
  const onceTypes = new Set<RuleAction["type"]>(["SET_PRIORITY", "SET_CATEGORY", "ASSIGN", "SET_STATUS", "EMAIL_CUSTOMER"]);

  const submit = () =>
    save.mutate(
      { id: rule?.id, rule: toRuleInput(form) },
      {
        onSuccess: () => {
          toast.success(rule ? "Regel gespeichert" : form.isActive ? "Regel angelegt und eingeschaltet" : "Regel angelegt (ausgeschaltet)");
          onClose();
        },
      },
    );

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="space-y-4"
      aria-label="Regel bearbeiten"
    >
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
        <Field label="Name">
          <Input value={form.name} onChange={(e) => setForm({ name: e.target.value })} required minLength={2} maxLength={120} autoFocus={!rule} />
        </Field>
        <label className="flex items-center gap-2 self-end pb-1.5 font-medium sm:justify-end">
          <Checkbox checked={form.isActive} onChange={(e) => setForm({ isActive: e.target.checked })} /> Regel ist eingeschaltet
        </label>
        <Field label="Beschreibung (optional)" className="sm:col-span-2">
          <Textarea value={form.description} onChange={(e) => setForm({ description: e.target.value })} rows={2} maxLength={1000} />
        </Field>
      </div>

      <fieldset className="rounded-lg border border-line p-3 max-sm:p-2">
        <legend className="px-1 font-semibold">Wann?</legend>
        <div className="grid gap-2 sm:grid-cols-[14rem_minmax(0,1fr)]">
          <NativeSelect aria-label="Auslöser" value={form.trigger} onChange={(e) => setForm({ trigger: e.target.value as AutomationTrigger })}>
            {TRIGGERS.map((t) => (
              <option key={t} value={t}>
                {TRIGGER_LABEL[t]}
              </option>
            ))}
          </NativeSelect>
          <p className="self-center text-[12px] text-ink-3">{TRIGGER_HINT[form.trigger]}</p>
        </div>
        {form.trigger === "TICKET_UPDATED" ? (
          <div className="mt-2">
            <Picker multiple label="Nur bei Änderung von" placeholder="Bei jeder Änderung" options={UPDATE_FIELDS.map((f) => ({ value: f, label: UPDATE_FIELD_LABEL[f] }))} value={form.fields} onChange={(fields) => setForm({ fields: fields as RuleForm["fields"] })} />
          </div>
        ) : null}
        {form.trigger === "TIME_ELAPSED" ? (
          <div className="mt-2 flex flex-wrap items-center gap-1.5" data-testid="time-trigger">
            <NativeSelect
              aria-label="Zeitpunkt"
              value={form.time.kind}
              onChange={(e) => {
                const kind = e.target.value as TimeTrigger["kind"];
                const time: TimeTrigger =
                  kind === "STATUS_SINCE"
                    ? { kind, status: "PENDING", amount: 3, unit: "BUSINESS_DAYS" }
                    : kind === "SLA_DUE_IN"
                      ? { kind, amount: 60, unit: "MINUTES" }
                      : kind === "FOLLOW_UP_DUE"
                        ? { kind }
                        : { kind, amount: 1, unit: "DAYS" };
                setForm({ time });
              }}
              className="w-auto"
            >
              {(Object.keys(TIME_KIND_LABEL) as TimeTrigger["kind"][]).map((k) => (
                <option key={k} value={k}>
                  {TIME_KIND_LABEL[k]}
                </option>
              ))}
            </NativeSelect>
            {form.time.kind === "STATUS_SINCE" ? (
              <NativeSelect aria-label="Status" value={form.time.status} onChange={(e) => setForm({ time: { ...(form.time as Extract<TimeTrigger, { kind: "STATUS_SINCE" }>), status: e.target.value as (typeof TIME_STATUSES)[number] } })} className="w-auto">
                {TIME_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABEL[s]}
                  </option>
                ))}
              </NativeSelect>
            ) : null}
            {form.time.kind !== "FOLLOW_UP_DUE" ? (
              <>
                <Input aria-label="Dauer" type="number" min={1} max={10000} value={form.time.amount} onChange={(e) => setForm({ time: { ...form.time, amount: Math.max(1, Number(e.target.value) || 1) } as TimeTrigger })} className="w-20" />
                <NativeSelect aria-label="Einheit" value={form.time.unit} onChange={(e) => setForm({ time: { ...form.time, unit: e.target.value } as TimeTrigger })} className="w-auto">
                  {(form.time.kind === "SLA_DUE_IN" ? (["MINUTES", "HOURS"] as const) : DURATION_UNITS).map((u) => (
                    <option key={u} value={u}>
                      {UNIT_LABEL[u].many}
                    </option>
                  ))}
                </NativeSelect>
              </>
            ) : null}
          </div>
        ) : null}
      </fieldset>

      <div className="grid gap-3">
        <ConditionGroup title="Alle diese Bedingungen" hint="Jede muss zutreffen (UND). Leer: keine Einschränkung." items={form.all} onChange={(all) => setForm({ all })} options={options.data} results={resultFor("all")} />
        <ConditionGroup title="Mindestens eine dieser Bedingungen" hint="Eine genügt (ODER). Leer: keine Einschränkung." items={form.any} onChange={(any) => setForm({ any })} options={options.data} results={resultFor("any")} />
      </div>

      <fieldset className="rounded-lg border border-line p-3 max-sm:p-2">
        <legend className="px-1 font-semibold">Dann</legend>
        <p className="mb-2 text-[12px] text-ink-3">Ausgeführt als System, protokolliert „durch Regel“ und im Verlauf sichtbar. Regeln buchen keine Zeiten, schließen nie endgültig und ändern nichts außerhalb des ServiceDesk.</p>
        <ol className="space-y-2">
          {form.actions.map((action, i) => (
            <li key={i} className="grid grid-cols-[minmax(0,15rem)_minmax(0,1fr)_auto] items-start gap-1.5 max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:rounded-md max-sm:border max-sm:border-line max-sm:p-2" data-testid="action-row">
              <NativeSelect aria-label="Aktion" value={action.type} onChange={(e) => setAction(i, defaultAction(e.target.value as RuleAction["type"], options.data))}>
                {ACTION_ORDER.map((t) => (
                  <option key={t} value={t} disabled={t !== action.type && onceTypes.has(t) && usedTypes.has(t)}>
                    {ACTION_LABEL[t]}
                  </option>
                ))}
              </NativeSelect>
              <div className="min-w-0 max-sm:order-last max-sm:col-span-2">
                <ActionEditor action={action} onChange={(next) => setAction(i, next)} form={form} setForm={setForm} options={options.data} />
              </div>
              <Button variant="ghost" size="icon-sm" onClick={() => setForm({ actions: form.actions.filter((_, j) => j !== i) })} aria-label="Aktion entfernen" disabled={form.actions.length === 1}>
                <Trash2 />
              </Button>
            </li>
          ))}
        </ol>
        <Button variant="ghost" size="sm" className="mt-1.5" onClick={() => setForm({ actions: [...form.actions, defaultAction(ACTION_ORDER.find((t) => !(onceTypes.has(t) && usedTypes.has(t)))!, options.data)] })} disabled={form.actions.length >= 20}>
          <Plus /> Aktion
        </Button>
      </fieldset>

      <section className="rounded-lg border border-dashed border-line-strong p-3 max-sm:p-2" aria-label="Regel testen">
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Testen mit Ticket" hint="Ticketnummer – prüft Bedingungen und zeigt, was geschehen würde, ohne etwas zu ändern." className="min-w-0 flex-1">
            <Input value={testTicket} onChange={(e) => setTestTicket(e.target.value)} inputMode="numeric" placeholder="z. B. 1042" />
          </Field>
          <Button disabled={!testTicket.trim() || test.isPending} onClick={() => test.mutate({ ticket: testTicket.trim(), ruleId: rule?.id, rule: { ...toRuleInput(form), name: form.name.trim() || "Test" } })}>
            <FlaskConical /> Testen
          </Button>
        </div>
        <ErrorNote error={test.error} className="mt-2" />
        {test.data ? <TestResult result={test.data} /> : null}
        {test.data && form.all.length + form.any.length > 0 ? (
          <ul className="mt-1 space-y-0.5 text-[11px] text-ink-3">
            {[...form.all.map((c) => ["all", c] as const), ...form.any.map((c) => ["any", c] as const)].map(([group, c], i) => (
              <li key={i}>{`${group === "all" ? "Alle" : "Mind. eine"}: ${describeCondition(c, lookup)}`}</li>
            ))}
          </ul>
        ) : null}
      </section>

      <ErrorNote error={save.error} />
      {/* Bleibt beim Scrollen sichtbar; deckt den unteren Innenabstand des Dialogs mit ab. */}
      <div className="sticky -bottom-4 z-10 -mx-5 -mb-4 flex items-center justify-end gap-2 border-t border-line bg-surface px-5 py-3 max-sm:-mx-4 max-sm:px-4">
        <Button variant="ghost" onClick={onClose}>
          Abbrechen
        </Button>
        <Button type="submit" variant="primary" disabled={save.isPending || form.name.trim().length < 2}>
          {rule ? "Regel speichern" : "Regel anlegen"}
        </Button>
      </div>
    </form>
  );
}
