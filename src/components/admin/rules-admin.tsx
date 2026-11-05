"use client";

import { ArrowDown, ArrowUp, Copy, GripVertical, History, Mail, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import { Dialog, DialogContent, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/overlays";
import { useDeleteRule, useDuplicateRule, usePatchRule, useReorderRules, useRuleExecutions, useRuleOptions, useRules, type RuleDto } from "@/lib/client/automation";
import { formatDateTime, formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ACTION_LABEL, describeAction, describeCondition, describeTimeTrigger, EXECUTION_STATUS_LABEL, TRIGGER_LABEL } from "@/modules/automation/labels";
import type { Condition, RuleAction, TimeTrigger } from "@/modules/automation/schemas";
import { nameLookup, RuleEditor } from "./rule-editor";
import { ReminderPresetButton } from "./rules-presets";
import { Panel } from "./shared";

/**
 * Verwaltung → „Regeln“: Liste in Ausführungsreihenfolge (Ziehen und Ablegen, auf Touch-Geräten mit Pfeilen),
 * Ein/Aus, Bearbeiten und Testen, Duplizieren, Löschen und die letzten Ausführungen je Regel.
 */

/** Schalter im Stil der Plattform (Ein/Aus). */
function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (checked: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn("relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 pointer-coarse:h-6 pointer-coarse:w-11", checked ? "bg-accent" : "bg-line-strong")}
    >
      <span className={cn("inline-block size-4 rounded-full bg-white shadow transition-transform pointer-coarse:size-5", checked ? "translate-x-[18px] pointer-coarse:translate-x-[22px]" : "translate-x-0.5")} />
    </button>
  );
}

function RuleSummary({ rule, lookup }: { rule: RuleDto; lookup: ReturnType<typeof nameLookup> }) {
  const conditions = rule.conditions as { all: Condition[]; any: Condition[] };
  const actions = rule.actions as RuleAction[];
  const time = (rule.triggerConfig as { time?: TimeTrigger }).time;
  const when = rule.trigger === "TIME_ELAPSED" && time ? describeTimeTrigger(time) : TRIGGER_LABEL[rule.trigger];
  const conds = [...conditions.all.map((c) => describeCondition(c, lookup)), ...(conditions.any.length ? [`mind. eine von: ${conditions.any.map((c) => describeCondition(c, lookup)).join(" · ")}`] : [])];
  return (
    <p className="text-[12px] text-ink-2">
      <span className="font-medium text-ink">{when}</span>
      {conds.length ? ` · wenn ${conds.join(" und ")}` : ""}
      {" → "}
      {actions.map((a) => describeAction(a, lookup)).join(", ")}
    </p>
  );
}

function ExecutionsDialog({ rule, onClose }: { rule: RuleDto | null; onClose: () => void }) {
  const executions = useRuleExecutions(rule?.id ?? null);
  return (
    <Dialog open={rule !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`Letzte Ausführungen: ${rule?.name ?? ""}`} description="Die 50 jüngsten Ausführungen mit dem Ergebnis je Aktion." wide>
        <ErrorNote error={executions.error} />
        {executions.isLoading ? <Skeleton className="h-24" /> : null}
        {executions.data?.length === 0 ? <p className="py-6 text-center text-ink-2">Diese Regel wurde noch nicht ausgeführt.</p> : null}
        <ul className="divide-y divide-line">
          {executions.data?.map((e) => (
            <li key={e.id} className="py-2">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className={cn("rounded px-1.5 py-0.5 text-[11px] font-semibold", e.status === "APPLIED" ? "bg-ok-soft text-ok" : e.status === "FAILED" ? "bg-danger-soft text-danger" : "bg-surface-2 text-ink-2")}>{EXECUTION_STATUS_LABEL[e.status]}</span>
                {e.ticketNumber ? (
                  e.ticketSubject !== null ? (
                    <Link href={`/tickets/${e.ticketNumber}`} className="min-w-0 truncate font-medium text-accent hover:underline">
                      #{e.ticketNumber} {e.ticketSubject}
                    </Link>
                  ) : (
                    <span className="text-ink-2">#{e.ticketNumber}</span>
                  )
                ) : null}
                <time className="ml-auto text-[12px] text-ink-3" dateTime={e.at} title={formatDateTime(e.at)}>
                  {formatRelative(e.at)}
                </time>
              </div>
              {e.error ? <p className="mt-0.5 text-[12px] text-danger">{e.error}</p> : null}
              {e.summary.length ? (
                <ul className="mt-0.5 space-y-0.5">
                  {e.summary.map((s, i) => (
                    <li key={i} className="text-[12px] text-ink-2">
                      {ACTION_LABEL[s.type as keyof typeof ACTION_LABEL] ?? "Hinweis"}: {s.detail}
                      {s.outcome === "skip" ? " (übersprungen)" : s.outcome === "noop" ? " (keine Änderung nötig)" : ""}
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

export function RulesTab() {
  const rules = useRules();
  const options = useRuleOptions();
  const lookup = React.useMemo(() => nameLookup(options.data), [options.data]);
  const patch = usePatchRule();
  const reorder = useReorderRules();
  const duplicate = useDuplicateRule();
  const remove = useDeleteRule();
  const confirm = useConfirm();
  const [editor, setEditor] = React.useState<{ open: boolean; rule?: RuleDto }>({ open: false });
  const [log, setLog] = React.useState<RuleDto | null>(null);
  const [dragId, setDragId] = React.useState<string | null>(null);
  const [overId, setOverId] = React.useState<string | null>(null);
  const items = rules.data ?? [];

  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length || from === to) return;
    const ids = items.map((r) => r.id);
    const [id] = ids.splice(from, 1);
    ids.splice(to, 0, id!);
    reorder.mutate(ids);
  };

  return (
    <Panel
      title="Regeln"
      description="Automatische Abläufe: Wann (Auslöser), wenn (Bedingungen), dann (Aktionen). Ausgeführt in dieser Reihenfolge; Änderungen durch Regeln lösen keine weiteren Regeln aus."
      action={
        <span className="flex flex-wrap items-center gap-2">
          <ReminderPresetButton />
          <Button variant="primary" size="sm" onClick={() => setEditor({ open: true })}>
            <Plus /> Regel anlegen
          </Button>
        </span>
      }
    >
      <ErrorNote error={rules.error} className="m-3" />
      {rules.isLoading ? <Skeleton className="m-4 h-24" /> : null}
      {rules.isSuccess && items.length === 0 ? <p className="px-4 py-6 text-center text-ink-2">Noch keine Regeln. Legen Sie die erste an – neue Regeln sind ausgeschaltet, bis Sie sie einschalten.</p> : null}
      <ol aria-label="Regeln in Ausführungsreihenfolge">
        {items.map((rule, index) => {
          const actions = rule.actions as RuleAction[];
          const sendsMail = actions.some((a) => a.type === "EMAIL_CUSTOMER");
          return (
            <li
              key={rule.id}
              draggable
              onDragStart={(e) => {
                setDragId(rule.id);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", rule.id);
              }}
              onDragOver={(e) => {
                if (!dragId) return;
                e.preventDefault();
                setOverId(rule.id);
              }}
              onDragLeave={() => setOverId((o) => (o === rule.id ? null : o))}
              onDrop={(e) => {
                e.preventDefault();
                const from = items.findIndex((r) => r.id === dragId);
                setDragId(null);
                setOverId(null);
                if (from >= 0) move(from, index);
              }}
              onDragEnd={() => {
                setDragId(null);
                setOverId(null);
              }}
              className={cn("flex items-start gap-2 border-b border-line px-3 py-2.5 last:border-b-0", dragId === rule.id && "opacity-50", overId === rule.id && dragId !== rule.id && "bg-accent-soft", !rule.isActive && "bg-surface-2/50")}
              data-testid="rule-row"
            >
              <span className="mt-0.5 flex shrink-0 cursor-grab touch-none flex-col items-center text-ink-3 max-sm:hidden" title="Ziehen, um die Reihenfolge zu ändern" aria-hidden>
                <GripVertical className="size-4" />
              </span>
              <span className="tnum mt-0.5 w-5 shrink-0 text-right text-[12px] text-ink-3">{index + 1}.</span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className={cn("font-medium", !rule.isActive && "text-ink-2")}>{rule.name}</span>
                  {!rule.isActive ? <span className="rounded bg-surface-2 px-1.5 py-0.5 text-[11px] text-ink-3">ausgeschaltet</span> : null}
                  {sendsMail ? (
                    <span
                      className={cn("inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-semibold", rule.allowCustomerEmail ? "bg-danger-soft text-danger" : "bg-surface-2 text-ink-3")}
                      title={rule.allowCustomerEmail ? "Diese Regel sendet E-Mails an Kunden." : "E-Mail an Kunden ist nicht freigegeben – die Aktion wird übersprungen."}
                    >
                      <Mail className="size-3" /> {rule.allowCustomerEmail ? "sendet E-Mails an Kunden" : "E-Mail nicht freigegeben"}
                    </span>
                  ) : null}
                  {rule.invalid ? <span className="rounded bg-danger-soft px-1.5 py-0.5 text-[11px] text-danger">ungültig – wird nicht ausgeführt</span> : null}
                </div>
                <RuleSummary rule={rule} lookup={lookup} />
                <p className="mt-0.5 text-[11px] text-ink-3">
                  {rule.lastRunAt ? `Zuletzt ausgeführt ${formatRelative(rule.lastRunAt)}` : "Noch nie ausgeführt"}
                  {rule.recent.applied + rule.recent.skipped + rule.recent.failed > 0 ? ` · 7 Tage: ${rule.recent.applied} ausgeführt, ${rule.recent.skipped} übersprungen${rule.recent.failed ? `, ${rule.recent.failed} Fehler` : ""}` : ""}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Switch checked={rule.isActive} label={`Regel „${rule.name}“ ${rule.isActive ? "ausschalten" : "einschalten"}`} disabled={patch.isPending} onChange={(isActive) => patch.mutate({ id: rule.id, patch: { isActive } })} />
                <div className="hidden flex-col pointer-coarse:flex">
                  <Button variant="ghost" size="icon-sm" aria-label="Nach oben" disabled={index === 0 || reorder.isPending} onClick={() => move(index, index - 1)}>
                    <ArrowUp />
                  </Button>
                  <Button variant="ghost" size="icon-sm" aria-label="Nach unten" disabled={index === items.length - 1 || reorder.isPending} onClick={() => move(index, index + 1)}>
                    <ArrowDown />
                  </Button>
                </div>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon-sm" aria-label={`Aktionen für „${rule.name}“`}>
                      <MoreHorizontal />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => setEditor({ open: true, rule })}>
                      <Pencil /> Bearbeiten und testen
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setLog(rule)}>
                      <History /> Letzte Ausführungen
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => duplicate.mutate(rule.id)}>
                      <Copy /> Duplizieren
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={index === 0} onSelect={() => move(index, index - 1)}>
                      <ArrowUp /> Nach oben
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={index === items.length - 1} onSelect={() => move(index, index + 1)}>
                      <ArrowDown /> Nach unten
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      className="text-danger focus:text-danger"
                      onSelect={async () => {
                        const ok = await confirm({ title: `Regel „${rule.name}“ löschen?`, description: "Das Ausführungsprotokoll der Regel wird gelöscht. Was die Regel an Tickets geändert hat, bleibt im Verlauf und im Audit-Log.", confirmLabel: "Regel löschen", danger: true });
                        if (ok) remove.mutate(rule.id);
                      }}
                    >
                      <Trash2 /> Löschen
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </li>
          );
        })}
      </ol>
      <Dialog open={editor.open} onOpenChange={(o) => !o && setEditor((d) => ({ ...d, open: false }))}>
        <DialogContent title={editor.rule ? `Regel „${editor.rule.name}“ bearbeiten` : "Regel anlegen"} description="Auslöser, Bedingungen und Aktionen – vor dem Einschalten mit einem vorhandenen Ticket testen." wide className="max-w-4xl">
          {editor.open ? <RuleEditor key={editor.rule?.id ?? "neu"} rule={editor.rule} onClose={() => setEditor((d) => ({ ...d, open: false }))} /> : null}
        </DialogContent>
      </Dialog>
      <ExecutionsDialog rule={log} onClose={() => setLog(null)} />
    </Panel>
  );
}
