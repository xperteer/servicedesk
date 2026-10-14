"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Serialized } from "@/lib/utils";
import type { LexwareSettingsView, LexwareTestStep } from "@/modules/lexware/admin";
import type { LexwareSettingsInput } from "@/modules/lexware/schemas";
import type { LexwareRunResult } from "@/modules/lexware/sync";
import { apiFetch } from "./api";

/** Abfragen und Änderungen der Anbindung an Lexware Office (siehe docs/API.md, Abschnitt „Lexware Office“). */

export type LexwareSettingsDto = Serialized<LexwareSettingsView>;
export type LexwareTestResultDto = { ok: boolean; steps: LexwareTestStep[] };
export type LexwareSyncResultDto = { result: LexwareRunResult; settings: LexwareSettingsDto };

export const lexwareKeys = { settings: ["admin", "lexware"] as const };

export function useLexwareSettings() {
  return useQuery({
    queryKey: lexwareKeys.settings,
    queryFn: () => apiFetch<LexwareSettingsDto>("/api/v1/admin/lexware"),
    // Läuft gerade ein Abgleich (z. B. der stündliche im Worker), den Zustand nachladen, bis er fertig ist.
    refetchInterval: (query) => (query.state.data?.running ? 5_000 : false),
  });
}

export function useUpdateLexwareSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: LexwareSettingsInput) => apiFetch<LexwareSettingsDto>("/api/v1/admin/lexware", { method: "PATCH", body: patch }),
    onSuccess: (data) => qc.setQueryData(lexwareKeys.settings, data),
  });
}

export function useTestLexware() {
  return useMutation({ mutationFn: () => apiFetch<LexwareTestResultDto>("/api/v1/admin/lexware/test", { method: "POST" }) });
}

export function useSyncLexware() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiFetch<LexwareSyncResultDto>("/api/v1/admin/lexware/sync", { method: "POST" }),
    onSuccess: (data) => {
      qc.setQueryData(lexwareKeys.settings, data.settings);
      // Neue oder geänderte Kunden: Listen und Stammdaten für Formulare neu laden.
      void qc.invalidateQueries({ queryKey: ["organizations"] });
      void qc.invalidateQueries({ queryKey: ["meta"] });
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: lexwareKeys.settings }),
  });
}
