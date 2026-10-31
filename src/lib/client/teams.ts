"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Serialized } from "@/lib/utils";
import type { TeamsSettingsInput } from "@/modules/teams/schemas";
import type { TeamsSettingsView } from "@/modules/teams/service";
import { apiFetch } from "./api";

/** Teams-Anbindung: Verwaltung und Verbindungstest (siehe docs/TEAMS.md). */

export type TeamsSettingsDto = Serialized<TeamsSettingsView>;
export type TeamsTestResultDto = { ok: boolean; message: string };

export const teamsKeys = {
  settings: ["admin", "teams"] as const,
};

export function useTeamsSettings() {
  return useQuery({
    queryKey: teamsKeys.settings,
    queryFn: () => apiFetch<TeamsSettingsDto>("/api/v1/admin/teams"),
  });
}

export function useUpdateTeamsSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: TeamsSettingsInput) => apiFetch<TeamsSettingsDto>("/api/v1/admin/teams", { method: "PATCH", body: patch }),
    onSuccess: (data) => qc.setQueryData(teamsKeys.settings, data),
  });
}

export function useTestTeams() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiFetch<TeamsTestResultDto>("/api/v1/admin/teams/test", { method: "POST" }),
    onSettled: () => void qc.invalidateQueries({ queryKey: teamsKeys.settings }),
  });
}
