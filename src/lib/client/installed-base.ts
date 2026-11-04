"use client";

import { useQuery } from "@tanstack/react-query";
import type { Serialized } from "@/lib/utils";
import type { InstalledBase } from "@/modules/monitoring/installed-base";
import { apiFetch } from "./api";

export type InstalledBaseDto = Serialized<InstalledBase>;

export function useInstalledBase() {
  return useQuery({ queryKey: ["installed-base"], queryFn: () => apiFetch<InstalledBaseDto>("/api/v1/reports/installed-base"), staleTime: 60_000 });
}
