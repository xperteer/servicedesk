"use client";

import { useQuery } from "@tanstack/react-query";
import type { Serialized } from "@/lib/utils";
import type { Dashboard } from "@/modules/dashboard/service";
import { apiFetch } from "./api";

export type DashboardDto = Serialized<Dashboard>;
export type DashboardTicketDto = DashboardDto["followUps"][number];

/** Kennzahlen der Startseite; jede Minute aktualisiert, solange die Seite offen ist. */
export function useDashboard() {
  return useQuery({ queryKey: ["dashboard"], queryFn: () => apiFetch<DashboardDto>("/api/v1/dashboard"), refetchInterval: 60_000, staleTime: 30_000 });
}
