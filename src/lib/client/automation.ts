"use client";

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { Serialized } from "@/lib/utils";
import type { MacroApplyResult, MacroItem } from "@/modules/automation/macros";
import type { MacroInput, RuleInput } from "@/modules/automation/schemas";
import type { RuleExecutionItem, RuleItem, RuleOptions, RuleTestResult } from "@/modules/automation/service";
import { apiFetch } from "./api";
import { invalidateTicket, showError } from "./queries";

/** Abfragen und Änderungen für Regeln und Makros (docs/API.md, Abschnitt „Regeln und Makros“). */

export type RuleDto = Serialized<RuleItem>;
export type RuleOptionsDto = Serialized<RuleOptions>;
export type RuleExecutionDto = Serialized<RuleExecutionItem>;
export type RuleTestDto = Serialized<RuleTestResult>;
export type MacroDto = Serialized<MacroItem>;
export type MacroApplyDto = Serialized<MacroApplyResult>;

export const automationKeys = {
  rules: ["admin", "rules"] as const,
  ruleOptions: ["admin", "rule-options"] as const,
  executions: (id: string) => ["admin", "rules", id, "executions"] as const,
  macros: (all: boolean) => ["macros", all ? "all" : "active"] as const,
};

export function useRules() {
  return useQuery({ queryKey: automationKeys.rules, queryFn: () => apiFetch<RuleDto[]>("/api/v1/admin/rules") });
}

export function useRuleOptions(enabled = true) {
  return useQuery({ queryKey: automationKeys.ruleOptions, queryFn: () => apiFetch<RuleOptionsDto>("/api/v1/admin/rules/options"), enabled, staleTime: 60_000 });
}

export function useRuleExecutions(id: string | null) {
  return useQuery({ queryKey: automationKeys.executions(id ?? ""), queryFn: () => apiFetch<RuleExecutionDto[]>(`/api/v1/admin/rules/${id}/executions`), enabled: Boolean(id), refetchInterval: 30_000 });
}

function invalidateRules(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: automationKeys.rules });
}

export function useSaveRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, rule }: { id?: string; rule: RuleInput }) => (id ? apiFetch<{ id: string }>(`/api/v1/admin/rules/${id}`, { method: "PATCH", body: rule }) : apiFetch<{ id: string }>("/api/v1/admin/rules", { method: "POST", body: rule })),
    onSuccess: () => invalidateRules(qc),
  });
}

/** Kleine Änderungen aus der Liste (ein-/ausschalten). */
export function usePatchRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Partial<RuleInput> }) => apiFetch(`/api/v1/admin/rules/${id}`, { method: "PATCH", body: patch }),
    onSuccess: () => invalidateRules(qc),
    onError: (err) => {
      showError(err);
      invalidateRules(qc);
    },
  });
}

export function useDuplicateRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch<{ id: string }>(`/api/v1/admin/rules/${id}/duplicate`, { method: "POST" }),
    onSuccess: () => {
      invalidateRules(qc);
      toast.success("Regel dupliziert – die Kopie ist ausgeschaltet");
    },
    onError: showError,
  });
}

export function useDeleteRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/admin/rules/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      invalidateRules(qc);
      toast.success("Regel gelöscht");
    },
    onError: showError,
  });
}

export function useReorderRules() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[]) => apiFetch("/api/v1/admin/rules/reorder", { method: "POST", body: { ids } }),
    onMutate: async (ids) => {
      // Sofort in der neuen Reihenfolge anzeigen; bei einem Fehler lädt die Liste neu.
      await qc.cancelQueries({ queryKey: automationKeys.rules });
      const previous = qc.getQueryData<RuleDto[]>(automationKeys.rules);
      if (previous) qc.setQueryData(automationKeys.rules, ids.map((id) => previous.find((r) => r.id === id)!).filter(Boolean));
    },
    onError: (err) => {
      showError(err);
      invalidateRules(qc);
    },
    onSettled: () => invalidateRules(qc),
  });
}

export function useTestRule() {
  return useMutation({
    mutationFn: (input: { ticket: string; ruleId?: string; rule: Partial<RuleInput> }) => apiFetch<RuleTestDto>("/api/v1/admin/rules/test", { method: "POST", body: input }),
  });
}

// ───────────────────────────── Makros ─────────────────────────────

export function useMacros(options: { all?: boolean; enabled?: boolean } = {}) {
  const all = options.all ?? false;
  return useQuery({ queryKey: automationKeys.macros(all), queryFn: () => apiFetch<MacroDto[]>("/api/v1/macros", { query: all ? { all: 1 } : undefined }), enabled: options.enabled ?? true, staleTime: 30_000 });
}

function invalidateMacros(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: ["macros"] });
}

export function useSaveMacro() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, macro }: { id?: string; macro: Partial<MacroInput> }) => (id ? apiFetch(`/api/v1/macros/${id}`, { method: "PATCH", body: macro }) : apiFetch("/api/v1/macros", { method: "POST", body: macro })),
    onSuccess: () => invalidateMacros(qc),
  });
}

export function useDeleteMacro() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/macros/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      invalidateMacros(qc);
      toast.success("Makro gelöscht");
    },
    onError: showError,
  });
}

/** Makro auf ein Ticket anwenden; „Rückgängig“ und das Einfügen des Entwurfs übernimmt der Aufrufer. */
export function useApplyMacro(ticketNumber: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (macroId: string) => apiFetch<MacroApplyDto>(`/api/v1/tickets/${ticketNumber}/macro`, { method: "POST", body: { macroId } }),
    onSuccess: () => invalidateTicket(qc, ticketNumber),
    onError: showError,
  });
}

export function useBulkMacro() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { macroId: string; ticketIds: string[] }) => apiFetch<{ updated: number; skipped: { id: string; reason: string }[]; textSkipped: boolean }>("/api/v1/tickets/bulk-macro", { method: "POST", body: input }),
    onSuccess: (result) => {
      invalidateTicket(qc);
      const text = result.textSkipped ? " Der Text des Makros wird nur im einzelnen Ticket eingefügt." : "";
      if (result.skipped.length) toast.warning(`${result.updated} geändert, ${result.skipped.length} übersprungen: ${result.skipped[0]!.reason}${text}`);
      else toast.success(`Makro auf ${result.updated} ${result.updated === 1 ? "Ticket" : "Tickets"} angewendet.${text}`);
    },
    onError: showError,
  });
}

/** Ereignisse für Makros aus der Befehlspalette an die geöffnete Ticketansicht. */
export const MACRO_EVENT = "sd:macro";
export type MacroEventDetail = { ticketNumber: number; macroId: string | null };

export type TicketSettingsDto = { autoCloseSolvedAfterDays: number; fromServerDefault: boolean };

/** Frist für das endgültige Schließen gelöster Tickets (Verwaltung → Regeln). */
export function useTicketSettings() {
  return useQuery({ queryKey: ["admin", "ticket-settings"], queryFn: () => apiFetch<TicketSettingsDto>("/api/v1/admin/ticket-settings") });
}

export function useSaveTicketSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { autoCloseSolvedAfterDays: number }) => apiFetch<TicketSettingsDto>("/api/v1/admin/ticket-settings", { method: "PATCH", body: input }),
    onSuccess: (data) => qc.setQueryData(["admin", "ticket-settings"], data),
    onError: showError,
  });
}
