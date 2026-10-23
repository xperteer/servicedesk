"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { Serialized } from "@/lib/utils";
import type { Report } from "@/modules/reports/service";
import type { SurveySettingsView } from "@/modules/survey/service";
import { apiFetch } from "./api";

export type ReportDto = Serialized<Report>;
export type SurveySettingsDto = Serialized<SurveySettingsView>;

/** Zeitraum und Filter der Auswertung, wie sie in der Adresszeile stehen. */
export type ReportParams = { period: string; from?: string; to?: string; organizationId?: string[]; assignee?: string[]; categoryId?: string[]; channel?: string[] };

export function reportSearch(params: ReportParams, extra: Record<string, string> = {}): string {
  const sp = new URLSearchParams();
  sp.set("period", params.period);
  if (params.period === "custom") {
    if (params.from) sp.set("from", params.from);
    if (params.to) sp.set("to", params.to);
  }
  for (const key of ["organizationId", "assignee", "categoryId", "channel"] as const) {
    const values = params[key];
    if (values?.length) sp.set(key, values.join(","));
  }
  for (const [k, v] of Object.entries(extra)) sp.set(k, v);
  return sp.toString();
}

export function useReport(params: ReportParams, enabled = true) {
  return useQuery({
    queryKey: ["report", params],
    queryFn: () => apiFetch<ReportDto>(`/api/v1/reports?${reportSearch(params)}`),
    placeholderData: keepPreviousData,
    enabled,
    staleTime: 60_000,
  });
}

export function useSurveySettings() {
  return useQuery({ queryKey: ["survey-settings"], queryFn: () => apiFetch<SurveySettingsDto>("/api/v1/admin/survey") });
}
