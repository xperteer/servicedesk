"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Serialized } from "@/lib/utils";
import type { CreateRemoteSessionInput, TeamViewerSettingsInput, UpdateRemoteSessionInput } from "@/modules/teamviewer/schemas";
import type { RemoteConnectionView, UpdateRemoteConnectionInput } from "@/modules/teamviewer/direct-service";
import type { RemoteSessionView, TeamViewerSettingsView, TeamViewerTestStep } from "@/modules/teamviewer/service";
import { apiFetch } from "./api";

/** Fernwartung mit TeamViewer: Verwaltung und Servicefälle am Ticket (siehe docs/TEAMVIEWER.md). */

export type TeamViewerSettingsDto = Serialized<TeamViewerSettingsView>;
export type TeamViewerTestResultDto = {
  ok: boolean;
  steps: TeamViewerTestStep[];
};
export type RemoteSessionDto = Serialized<RemoteSessionView>;
export type RemoteSessionsDto = {
  enabled: boolean;
  reason: string | null;
  sessions: RemoteSessionDto[];
};

export const teamViewerKeys = {
  settings: ["admin", "teamviewer"] as const,
  ticket: (number: number) => ["tickets", String(number), "remote-sessions"] as const,
};

export function useTeamViewerSettings() {
  return useQuery({
    queryKey: teamViewerKeys.settings,
    queryFn: () => apiFetch<TeamViewerSettingsDto>("/api/v1/admin/teamviewer"),
  });
}

export function useUpdateTeamViewerSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: TeamViewerSettingsInput) =>
      apiFetch<TeamViewerSettingsDto>("/api/v1/admin/teamviewer", {
        method: "PATCH",
        body: patch,
      }),
    onSuccess: (data) => qc.setQueryData(teamViewerKeys.settings, data),
  });
}

export function useTestTeamViewer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiFetch<TeamViewerTestResultDto>("/api/v1/admin/teamviewer/test", {
        method: "POST",
      }),
    onSettled: () => void qc.invalidateQueries({ queryKey: teamViewerKeys.settings }),
  });
}

/** Servicefälle eines Tickets; solange einer offen ist, regelmäßig nachladen (Verbindung, Dauer). */
export function useRemoteSessions(number: number, enabled = true) {
  return useQuery({
    queryKey: teamViewerKeys.ticket(number),
    queryFn: () => apiFetch<RemoteSessionsDto>(`/api/v1/tickets/${number}/remote-sessions`),
    enabled,
    refetchInterval: (query) => (query.state.data?.sessions.some((s) => s.state === "OPEN") ? 30_000 : false),
  });
}

function useInvalidateRemote(number: number) {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: teamViewerKeys.ticket(number) });
    void qc.invalidateQueries({ queryKey: ["timeline", String(number)] });
  };
}

export function useCreateRemoteSession(number: number) {
  const invalidate = useInvalidateRemote(number);
  return useMutation({
    mutationFn: (input: CreateRemoteSessionInput) =>
      apiFetch<RemoteSessionDto>(`/api/v1/tickets/${number}/remote-sessions`, {
        method: "POST",
        body: input,
      }),
    onSuccess: invalidate,
  });
}

export function useUpdateRemoteSession(number: number) {
  const invalidate = useInvalidateRemote(number);
  return useMutation({
    mutationFn: ({ id, ...patch }: UpdateRemoteSessionInput & { id: string }) => apiFetch<RemoteSessionDto>(`/api/v1/tickets/${number}/remote-sessions/${id}`, { method: "PATCH", body: patch }),
    onSuccess: invalidate,
  });
}

// ───────────────────────────── Direktverbindungen ─────────────────────────────

export type RemoteConnectionDto = Serialized<RemoteConnectionView>;
export type TicketRemoteConnectionDto = RemoteConnectionDto & { suggestedHere: boolean; description: string };
export type RemoteConnectionListDto = { active: boolean; syncedAt: string | null; error: string | null; unknownUser: number; connections: RemoteConnectionDto[] };

export const remoteConnectionKeys = {
  all: ["remote-connections"] as const,
  list: (status: string, mine: boolean) => ["remote-connections", "list", status, mine] as const,
  ticket: (number: number) => ["remote-connections", "ticket", String(number)] as const,
};

/** Zeiterfassung → „Fernwartungen“: Direktverbindungen aus den Verbindungsberichten. */
export function useRemoteConnections(status: "OPEN" | "BOOKED" | "IGNORED", mine: boolean) {
  return useQuery({
    queryKey: remoteConnectionKeys.list(status, mine),
    queryFn: () => apiFetch<RemoteConnectionListDto>(`/api/v1/remote-connections?status=${status}&mine=${mine ? "1" : "0"}`),
  });
}

/** Am Ticket: offene Direktverbindungen zum Kunden. */
export function useTicketRemoteConnections(number: number, enabled = true) {
  return useQuery({
    queryKey: remoteConnectionKeys.ticket(number),
    queryFn: () => apiFetch<{ connections: TicketRemoteConnectionDto[] }>(`/api/v1/tickets/${number}/remote-connections`),
    enabled,
  });
}

export function useUpdateRemoteConnection() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...patch }: UpdateRemoteConnectionInput & { id: string }) => apiFetch<{ id: string }>(`/api/v1/remote-connections/${id}`, { method: "PATCH", body: patch }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: remoteConnectionKeys.all }),
  });
}
