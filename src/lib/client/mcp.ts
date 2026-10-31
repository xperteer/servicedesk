"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Serialized } from "@/lib/utils";
import type { CreateApiTokenInput } from "@/modules/mcp/schemas";
import type { ApiTokenView } from "@/modules/mcp/tokens";
import { apiFetch } from "./api";

/** MCP-Zugang für externe KI-Assistenten: Tokens anlegen und widerrufen (docs/MCP.md). */

export type ApiTokenDto = Serialized<ApiTokenView>;
export type ApiTokensDto = { endpoint: string; tokens: ApiTokenDto[] };
export type CreatedApiTokenDto = { token: string; endpoint: string; apiToken: ApiTokenDto };

const key = ["admin", "api-tokens"] as const;

export function useApiTokens() {
  return useQuery({ queryKey: key, queryFn: () => apiFetch<ApiTokensDto>("/api/v1/admin/api-tokens") });
}

export function useCreateApiToken() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateApiTokenInput) => apiFetch<CreatedApiTokenDto>("/api/v1/admin/api-tokens", { method: "POST", body: input }),
    onSettled: () => void qc.invalidateQueries({ queryKey: key }),
  });
}

export function useRevokeApiToken() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch<ApiTokenDto>(`/api/v1/admin/api-tokens/${id}`, { method: "DELETE" }),
    onSettled: () => void qc.invalidateQueries({ queryKey: key }),
  });
}
