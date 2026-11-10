"use client";

import { useMutation } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Field, NativeSelect, Textarea } from "@/components/ui/input";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/overlays";
import { ErrorNote } from "@/components/ui/misc";
import type { TicketStatus } from "@/generated/prisma/enums";
import { apiFetch } from "@/lib/client/api";
import { showError, useMeta, type TicketDto } from "@/lib/client/queries";
import { cn } from "@/lib/utils";
import { useConfirm } from "@/components/ui/confirm";
import { SidebarSection } from "./sidebar-state";
import { useTicketTasks } from "./tasks";

/**
 * Lösung eines Tickets (docs/LOESUNG.md): Lösungsart und Beschreibung in der linken Spalte, das Fenster „Lösung
 * erfassen“ beim Lösen (Pflicht laut Verwaltung) und der Vorschlag mit KI.
 */

const RESOLUTION_MAX = 5000;

export type ResolutionValues = { resolutionCodeId: string | null; resolution: string | null };
type Suggestion = { resolutionCodeId: string | null; resolution: string; solved: boolean };
type Requirement = "OFF" | "CODE" | "BOTH";

function missing(requirement: Requirement, values: ResolutionValues): string | null {
  if (requirement === "OFF") return null;
  const code = !values.resolutionCodeId;
  const text = requirement === "BOTH" && !values.resolution?.trim();
  if (code && text) return "Bitte Lösungsart wählen und die Lösung kurz beschreiben.";
  if (code) return "Bitte eine Lösungsart wählen.";
  if (text) return "Bitte die Lösung kurz beschreiben.";
  return null;
}

/** Braucht dieser Statuswechsel noch eine Lösung? (Gleiche Regel wie auf dem Server.) */
export function needsResolution(requirement: Requirement | undefined, ticket: Pick<TicketDto, "status" | "resolution"> & { resolutionCode: { id: string } | null }, next: TicketStatus): boolean {
  if (!requirement || requirement === "OFF") return false;
  if (!(next === "SOLVED" || (next === "CLOSED" && ticket.status !== "SOLVED"))) return false;
  return missing(requirement, { resolutionCodeId: ticket.resolutionCode?.id ?? null, resolution: ticket.resolution }) !== null;
}

function useSuggestion(ticketNumber: number, onResult: (s: Suggestion) => void) {
  return useMutation({
    mutationFn: () => apiFetch<Suggestion>(`/api/v1/tickets/${ticketNumber}/resolution-suggestion`, { method: "POST" }),
    onSuccess: (s) => {
      onResult(s);
      if (!s.solved) toast.info("Im Verlauf ist keine eindeutige Lösung erkennbar – der Vorschlag beschreibt den letzten Stand. Bitte prüfen.");
    },
    onError: showError,
  });
}

function CodeSelect({ value, onChange, disabled, current, id }: { value: string | null; onChange: (id: string | null) => void; disabled?: boolean; current: { id: string; name: string } | null; id?: string }) {
  const meta = useMeta();
  const codes = meta.data?.resolutionCodes ?? [];
  // Eine inzwischen abgeschaltete Lösungsart bleibt sichtbar, solange sie am Ticket steht.
  const options = current && !codes.some((c) => c.id === current.id) ? [...codes, { id: current.id, name: `${current.name} (abgeschaltet)` }] : codes;
  return (
    <NativeSelect id={id} aria-label="Lösungsart" value={value ?? ""} disabled={disabled} onChange={(e) => onChange(e.target.value || null)} className="h-8">
      <option value="">– keine –</option>
      {options.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </NativeSelect>
  );
}

/** Abschnitt „Lösung“ in der linken Spalte: speichert beim Verlassen des Feldes bzw. bei Auswahl. */
export function ResolutionSection({ ticket, disabled, onPatch }: { ticket: TicketDto; disabled: boolean; onPatch: (values: Partial<ResolutionValues>) => void }) {
  const meta = useMeta();
  const [text, setText] = React.useState(ticket.resolution ?? "");
  const [synced, setSynced] = React.useState(ticket.resolution ?? "");
  // Neuer Stand vom Server (z. B. ein Kollege hat die Lösung geändert): übernehmen, solange hier nichts offen ist.
  if ((ticket.resolution ?? "") !== synced) {
    setSynced(ticket.resolution ?? "");
    if (text === synced) setText(ticket.resolution ?? "");
  }
  const suggest = useSuggestion(ticket.number, (s) => {
    setText(s.resolution);
    onPatch({ resolution: s.resolution || null, ...(s.resolutionCodeId && !ticket.resolutionCode ? { resolutionCodeId: s.resolutionCodeId } : {}) });
  });
  const requirement = meta.data?.resolutionRequirement ?? "OFF";
  const aiAvailable = Boolean(meta.data?.ai.llm);
  const solved = ticket.status === "SOLVED" || ticket.status === "CLOSED";
  const empty = !ticket.resolutionCode && !ticket.resolution;
  return (
    <SidebarSection
      name="resolution"
      title="Lösung"
      testId="resolution-section"
      badge={requirement !== "OFF" && !solved ? <span className="ml-1 text-[12px] font-normal text-ink-3">(Pflicht beim Lösen)</span> : null}
      summary={empty ? "noch nicht erfasst" : [ticket.resolutionCode?.name, ticket.resolution].filter(Boolean).join(" · ")}
      action={
        aiAvailable && !disabled ? (
          <Button variant="ghost" size="sm" className="h-6 px-1.5 text-[12px]" disabled={suggest.isPending} onClick={() => suggest.mutate()} title="Lösung aus dem Verlauf vorschlagen (KI) – Sie prüfen und ändern den Text danach.">
            <Sparkles className="size-3.5" aria-hidden /> {suggest.isPending ? "Wird erstellt …" : "Vorschlag mit KI"}
          </Button>
        ) : null
      }
    >
      <div className="space-y-1.5">
      <CodeSelect value={ticket.resolutionCode?.id ?? null} current={ticket.resolutionCode} disabled={disabled} onChange={(id) => onPatch({ resolutionCodeId: id })} />
      <Textarea
        aria-label="Lösung"
        placeholder={empty && solved ? "Keine Lösung erfasst." : "Was war die Ursache, was hat geholfen?"}
        value={text}
        disabled={disabled}
        maxLength={RESOLUTION_MAX}
        rows={text.length > 160 ? 5 : text ? 3 : 2}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => text.trim() !== (ticket.resolution ?? "") && onPatch({ resolution: text.trim() || null })}
        className={cn("min-h-12 text-[13px]", disabled && "bg-transparent")}
      />
      </div>
    </SidebarSection>
  );
}

type Pending = { status: TicketStatus; resolve: (values: ResolutionValues | null) => void };

/**
 * Fenster „Lösung erfassen“ vor dem Lösen. `guard(status)` liefert die zu speichernden Werte (oder `{}` wenn nichts
 * fehlt) – `null`, wenn der Mitarbeiter abbricht.
 */
export function useResolutionGuard(ticket: TicketDto) {
  const meta = useMeta();
  const confirm = useConfirm();
  const requirement = meta.data?.resolutionRequirement;
  const [pending, setPending] = React.useState<Pending | null>(null);
  // Offene Aufgaben (Checkliste): vor dem Lösen nachfragen – nur ein Hinweis, keine Sperre.
  const tasks = useTicketTasks(ticket.number);
  const openTasks = tasks.data?.open ?? 0;

  const guard = React.useCallback(
    async (status: TicketStatus): Promise<Partial<ResolutionValues> | null> => {
      const solving = status === "SOLVED" || (status === "CLOSED" && ticket.status !== "SOLVED");
      if (solving && openTasks > 0) {
        const ok = await confirm({
          title: openTasks === 1 ? "Eine Aufgabe ist noch offen" : `${openTasks} Aufgaben sind noch offen`,
          description: "Trotzdem lösen? Die offenen Aufgaben bleiben am Ticket stehen.",
          confirmLabel: status === "CLOSED" ? "Trotzdem schließen" : "Trotzdem lösen",
        });
        if (!ok) return null;
      }
      if (!needsResolution(requirement, ticket, status)) return {};
      return new Promise((resolve) => setPending({ status, resolve }));
    },
    [requirement, ticket, openTasks, confirm],
  );

  const close = (values: ResolutionValues | null) => {
    pending?.resolve(values);
    setPending(null);
  };

  const dialog = (
    <Dialog open={pending !== null} onOpenChange={(open) => !open && close(null)}>
      {pending ? (
        <DialogContent title="Lösung erfassen" description="Vor dem Lösen ist die Lösung auszufüllen (Verwaltung → Lösungsarten). Sie hilft bei ähnlichen Tickets und kann dem Kunden in der Lösungsmeldung gezeigt werden.">
          <ResolutionForm ticket={ticket} requirement={requirement ?? "OFF"} status={pending.status} onDone={close} aiAvailable={Boolean(meta.data?.ai.llm)} />
        </DialogContent>
      ) : null}
    </Dialog>
  );
  return { guard, dialog };
}

function ResolutionForm({ ticket, requirement, status, onDone, aiAvailable }: { ticket: TicketDto; requirement: Requirement; status: TicketStatus; onDone: (v: ResolutionValues | null) => void; aiAvailable: boolean }) {
  const [values, setValues] = React.useState<ResolutionValues>({ resolutionCodeId: ticket.resolutionCode?.id ?? null, resolution: ticket.resolution });
  const [tried, setTried] = React.useState(false);
  const suggest = useSuggestion(ticket.number, (s) => setValues((v) => ({ resolutionCodeId: v.resolutionCodeId ?? s.resolutionCodeId, resolution: s.resolution })));
  const problem = missing(requirement, values);
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (!problem) onDone({ resolutionCodeId: values.resolutionCodeId, resolution: values.resolution?.trim() || null });
      }}
    >
      <Field label="Lösungsart">
        <CodeSelect id="resolution-code" value={values.resolutionCodeId} current={ticket.resolutionCode} onChange={(id) => setValues((v) => ({ ...v, resolutionCodeId: id }))} />
      </Field>
      <Field label={requirement === "BOTH" ? "Lösung" : "Lösung (optional)"}>
        <Textarea
          aria-label="Lösung"
          autoFocus
          rows={5}
          maxLength={RESOLUTION_MAX}
          placeholder="Was war die Ursache, was hat geholfen?"
          value={values.resolution ?? ""}
          onChange={(e) => setValues((v) => ({ ...v, resolution: e.target.value }))}
        />
      </Field>
      {aiAvailable ? (
        <Button variant="ghost" size="sm" className="-ml-1.5" disabled={suggest.isPending} onClick={() => suggest.mutate()}>
          <Sparkles className="size-3.5" aria-hidden /> {suggest.isPending ? "Vorschlag wird erstellt …" : "Vorschlag mit KI"}
        </Button>
      ) : null}
      {tried && problem ? <ErrorNote error={new Error(problem)} /> : null}
      <DialogFooter>
        <Button variant="ghost" onClick={() => onDone(null)}>
          Abbrechen
        </Button>
        <Button type="submit" variant="primary">
          {status === "CLOSED" ? "Speichern und schließen" : "Speichern und lösen"}
        </Button>
      </DialogFooter>
    </form>
  );
}
