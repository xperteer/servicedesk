"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReleaseNoteInput } from "@/modules/releasenotes/model";
import { apiFetch } from "./api";

/** Versionshinweise in der Verwaltung (docs/VERSIONSHINWEISE.md). */

export type ReleaseNoteDto = {
  id: string;
  product: string;
  version: string;
  title: string;
  summary: string | null;
  sections: { kind: "NEW" | "IMPROVED" | "FIXED" | "SECURITY" | "DEPRECATED"; items: string[] }[];
  status: "DRAFT" | "PUBLISHED";
  audience: "ALL" | "SELECTED";
  organizationIds: string[];
  publishedAt: string | null;
  updatedAt: string;
};

export const releaseNoteKeys = { list: ["admin", "release-notes"] as const };

export function useReleaseNotes() {
  return useQuery({ queryKey: releaseNoteKeys.list, queryFn: () => apiFetch<ReleaseNoteDto[]>("/api/v1/admin/release-notes") });
}

export function useSaveReleaseNote() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string | null; input: ReleaseNoteInput }) =>
      id
        ? apiFetch<ReleaseNoteDto>(`/api/v1/admin/release-notes/${id}`, { method: "PUT", body: input })
        : apiFetch<ReleaseNoteDto>("/api/v1/admin/release-notes", { method: "POST", body: input }),
    onSettled: () => void qc.invalidateQueries({ queryKey: releaseNoteKeys.list }),
  });
}

export function useDeleteReleaseNote() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/admin/release-notes/${id}`, { method: "DELETE" }),
    onSettled: () => void qc.invalidateQueries({ queryKey: releaseNoteKeys.list }),
  });
}
