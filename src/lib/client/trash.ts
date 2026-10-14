"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiFetch } from "./api";
import { invalidateTicket, qk, showError, type TicketListDto } from "./queries";

/** Papierkorb: Löschen, Wiederherstellen und endgültiges Löschen – einzeln und als Massenaktion. */

type BulkResult = { done: number; skipped: { id: string; reason: string }[] };

const plural = (n: number) => `${n} ${n === 1 ? "Ticket" : "Tickets"}`;

function useRefresh() {
  const qc = useQueryClient();
  return () => {
    invalidateTicket(qc);
    void qc.invalidateQueries({ queryKey: qk.notifications });
    void qc.invalidateQueries({ queryKey: ["organization"] });
    void qc.invalidateQueries({ queryKey: ["organizations"] });
    void qc.invalidateQueries({ queryKey: ["mail"] });
    void qc.invalidateQueries({ queryKey: ["trash-count"] });
  };
}

/** Anzahl der Tickets im Papierkorb (für die Navigation der Ticketliste). */
export function useTrashCount() {
  return useQuery({
    queryKey: ["trash-count"],
    queryFn: async () => (await apiFetch<TicketListDto>("/api/v1/tickets", { query: { filter: { trash: true }, pageSize: 1 } })).total,
    refetchInterval: 60_000,
  });
}

export function useDeleteTicket() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (ref: string | number) => apiFetch<{ id: string; number: number; purgeAt: string }>(`/api/v1/tickets/${ref}`, { method: "DELETE" }),
    onSuccess: refresh,
    onError: showError,
  });
}

export function useRestoreTicket() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (ref: string | number) => apiFetch<{ id: string; number: number }>(`/api/v1/tickets/${ref}/restore`, { method: "POST" }),
    onSuccess: (result) => {
      refresh();
      toast.success(`Ticket #${result.number} wiederhergestellt`);
    },
    onError: showError,
  });
}

export function usePurgeTicket() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (ref: string | number) => apiFetch<{ id: string; number: number }>(`/api/v1/tickets/${ref}/purge`, { method: "POST" }),
    onSuccess: (result) => {
      refresh();
      toast.success(`Ticket #${result.number} endgültig gelöscht`);
    },
    onError: showError,
  });
}

const BULK_TEXT = {
  delete: { path: "bulk-delete", done: "in den Papierkorb verschoben" },
  restore: { path: "bulk-restore", done: "wiederhergestellt" },
  purge: { path: "bulk-purge", done: "endgültig gelöscht" },
} as const;

export function useBulkTrash(action: keyof typeof BULK_TEXT) {
  const refresh = useRefresh();
  const text = BULK_TEXT[action];
  return useMutation({
    mutationFn: (ticketIds: string[]) => apiFetch<BulkResult>(`/api/v1/tickets/${text.path}`, { method: "POST", body: { ticketIds } }),
    onSuccess: (result) => {
      refresh();
      if (result.skipped.length === 0) toast.success(`${plural(result.done)} ${text.done}`);
      else toast.warning(`${plural(result.done)} ${text.done}, ${result.skipped.length} übersprungen: ${result.skipped[0]!.reason}`, { duration: 10_000 });
    },
    onError: showError,
  });
}
