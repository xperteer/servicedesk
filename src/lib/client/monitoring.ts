"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Serialized } from "@/lib/utils";
import type { EnrollmentInfo, MonitoringAdminView } from "@/modules/monitoring/admin";
import type { OrganizationDiagnosis } from "@/modules/monitoring/diagnosis";
import type { CreateAgentInput, CreateCheckInput, CreateEnrollKeyInput, CreateMaintenanceInput, MonitorSettingsInput, UpdateAgentInput, UpdateCheckInput } from "@/modules/monitoring/schemas";
import type { MonitorCheckDetail, MonitoringOverview } from "@/modules/monitoring/service";
import { apiFetch } from "./api";

/** Abfragen und Änderungen des Monitorings (siehe docs/API.md, Abschnitt „Monitoring“). */

export type MonitoringOverviewDto = Serialized<MonitoringOverview>;
export type MonitorOrgDto = MonitoringOverviewDto["organizations"][number];
export type MonitorCheckDto = MonitorOrgDto["checks"][number];
export type MonitorCheckDetailDto = Serialized<MonitorCheckDetail>;
export type MonitoringAdminDto = Serialized<MonitoringAdminView>;
export type MonitorAdminAgentDto = MonitoringAdminDto["agents"][number];
export type MonitorAdminCheckDto = MonitorAdminAgentDto["checks"][number];
export type EnrollmentDto = { agent: { id: string; name: string; organization: { id: string; name: string } }; enrollment: Serialized<EnrollmentInfo> };
export type EnrollKeyResultDto = { id: string; organization: { id: string; name: string }; maxAgents: number; enrollment: Serialized<EnrollmentInfo> };
export type MonitorEnrollKeyDto = MonitoringAdminDto["enrollKeys"][number];

export const monitoringKeys = {
  overview: (query: { problems?: boolean; organizationId?: string }) => ["monitoring", "overview", query] as const,
  check: (id: string) => ["monitoring", "check", id] as const,
  admin: ["admin", "monitoring"] as const,
};

/** Übersicht; lädt alle 30 Sekunden neu (die Agenten melden sich jede Minute). */
export function useMonitoringOverview(query: { problems?: boolean; organizationId?: string } = {}, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: monitoringKeys.overview(query),
    queryFn: () => apiFetch<MonitoringOverviewDto>("/api/v1/monitoring", { query: { problems: query.problems ? 1 : undefined, organizationId: query.organizationId } }),
    refetchInterval: 30_000,
    enabled: options.enabled ?? true,
  });
}

export function useMonitorCheck(id: string | null) {
  return useQuery({
    queryKey: monitoringKeys.check(id ?? ""),
    queryFn: () => apiFetch<MonitorCheckDetailDto>(`/api/v1/monitoring/checks/${id}`),
    enabled: Boolean(id),
    refetchInterval: 30_000,
  });
}

export function useMonitoringAdmin() {
  return useQuery({
    queryKey: monitoringKeys.admin,
    queryFn: () => apiFetch<MonitoringAdminDto>("/api/v1/admin/monitoring"),
    // Wartet ein Agent auf seine Einrichtung, öfter nachsehen – die Einrichtung soll sofort sichtbar werden.
    refetchInterval: (query) => (query.state.data?.agents.some((a) => a.enrollmentPending) ? 5_000 : 30_000),
  });
}

function useAdminMutation<TArgs, TResult>(fn: (args: TArgs) => Promise<TResult>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: monitoringKeys.admin });
      void qc.invalidateQueries({ queryKey: ["monitoring"] });
    },
  });
}

export const useUpdateMonitorSettings = () => useAdminMutation((body: MonitorSettingsInput) => apiFetch("/api/v1/admin/monitoring", { method: "PATCH", body }));
export const useCreateAgent = () => useAdminMutation((body: CreateAgentInput) => apiFetch<EnrollmentDto>("/api/v1/admin/monitoring/agents", { method: "POST", body }));
export const useRenewEnrollment = () => useAdminMutation((id: string) => apiFetch<EnrollmentDto>(`/api/v1/admin/monitoring/agents/${id}/enrollment`, { method: "POST" }));
export const useCreateEnrollKey = () => useAdminMutation((body: CreateEnrollKeyInput) => apiFetch<EnrollKeyResultDto>("/api/v1/admin/monitoring/enroll-keys", { method: "POST", body }));
export const useRevokeEnrollKey = () => useAdminMutation((id: string) => apiFetch(`/api/v1/admin/monitoring/enroll-keys/${id}`, { method: "DELETE" }));
export const useUpdateAgent = () => useAdminMutation(({ id, ...body }: UpdateAgentInput & { id: string }) => apiFetch(`/api/v1/admin/monitoring/agents/${id}`, { method: "PATCH", body }));
export const useDeleteAgent = () => useAdminMutation((id: string) => apiFetch(`/api/v1/admin/monitoring/agents/${id}`, { method: "DELETE" }));
export const useCreateCheck = () => useAdminMutation((body: CreateCheckInput) => apiFetch<{ id: string }>("/api/v1/admin/monitoring/checks", { method: "POST", body }));
export const useUpdateCheck = () => useAdminMutation(({ id, ...body }: UpdateCheckInput & { id: string }) => apiFetch(`/api/v1/admin/monitoring/checks/${id}`, { method: "PATCH", body }));
export const useDeleteCheck = () => useAdminMutation((id: string) => apiFetch(`/api/v1/admin/monitoring/checks/${id}`, { method: "DELETE" }));
export const useCreateMaintenance = () => useAdminMutation((body: CreateMaintenanceInput) => apiFetch<{ id: string }>("/api/v1/admin/monitoring/maintenance", { method: "POST", body }));
export const useDeleteMaintenance = () => useAdminMutation((id: string) => apiFetch(`/api/v1/admin/monitoring/maintenance/${id}`, { method: "DELETE" }));

// ───────────────────────────── Systemdiagnose ─────────────────────────────

export type OrganizationDiagnosisDto = Serialized<OrganizationDiagnosis>;
export type DiagnosisAgentDto = OrganizationDiagnosisDto["agents"][number];

export const diagnosisKeys = { organization: (id: string) => ["monitoring", "diagnosis", id] as const };

/** Diagnose eines Kunden; solange eine Anforderung offen ist, alle 5 Sekunden nachladen. */
export function useOrganizationDiagnosis(organizationId: string | null | undefined) {
  return useQuery({
    queryKey: diagnosisKeys.organization(organizationId ?? ""),
    queryFn: () => apiFetch<OrganizationDiagnosisDto>(`/api/v1/organizations/${organizationId}/diagnosis`),
    enabled: Boolean(organizationId),
    refetchInterval: (query) => (query.state.data?.agents.some((a) => a.pending) ? 5_000 : false),
  });
}

export function useRequestDiagnosis(organizationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (agentId: string) => apiFetch<OrganizationDiagnosisDto>(`/api/v1/monitoring/agents/${agentId}/diagnosis`, { method: "POST" }),
    onSuccess: (data) => qc.setQueryData(diagnosisKeys.organization(organizationId), data),
  });
}
