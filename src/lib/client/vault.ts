"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { VaultLinkInput } from "@/modules/vault/schemas";
import type { VaultLinkList } from "@/modules/vault/service";
import { apiFetch } from "./api";

/** Kundensteckbrief: Verweise auf Zugangsdaten in Keeper. */

export type VaultLinkListDto = VaultLinkList;
export const vaultKeys = { organization: (id: string) => ["organizations", id, "vault-links"] as const };

export function useVaultLinks(organizationId: string | null | undefined) {
  return useQuery({ queryKey: vaultKeys.organization(organizationId ?? ""), queryFn: () => apiFetch<VaultLinkListDto>(`/api/v1/organizations/${organizationId}/vault-links`), enabled: Boolean(organizationId) });
}

export function useSaveVaultLink(organizationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...input }: VaultLinkInput & { id?: string }) =>
      apiFetch<VaultLinkListDto>(`/api/v1/organizations/${organizationId}/vault-links${id ? `/${id}` : ""}`, { method: id ? "PATCH" : "POST", body: input }),
    onSuccess: (data) => qc.setQueryData(vaultKeys.organization(organizationId), data),
  });
}

export function useDeleteVaultLink(organizationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch<VaultLinkListDto>(`/api/v1/organizations/${organizationId}/vault-links/${id}`, { method: "DELETE" }),
    onSuccess: (data) => qc.setQueryData(vaultKeys.organization(organizationId), data),
  });
}

/**
 * Öffnen protokollieren. Der Link selbst öffnet sich sofort im neuen Tab (kein Popup-Blocker); die Meldung an den
 * Server läuft parallel und übersteht das Verlassen der Seite (keepalive).
 */
export function logVaultLinkOpen(organizationId: string, linkId: string, ticketId?: string): void {
  void fetch(`/api/v1/organizations/${organizationId}/vault-links/${linkId}/open`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ticketId: ticketId ?? null }),
    keepalive: true,
    credentials: "same-origin",
  }).catch(() => undefined);
}
