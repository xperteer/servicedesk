"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { MentionCandidate } from "@/components/common/mention-list";
import { pendingMailPollInterval } from "@/lib/mail-ui";
import type { Serialized } from "@/lib/utils";
import type { Meta } from "@/modules/catalog/service";
import type { NotificationList } from "@/modules/notifications/service";
import type { OrganizationDetail, OrganizationListItem, OrganizationOptions } from "@/modules/organizations/service";
import type { GlobalSearchResult } from "@/modules/search/service";
import type { BulkUpdateInput, CreateCommentInput, TicketFilter, TicketSortField, UpdateTicketInput } from "@/modules/tickets/schemas";
import type { TicketDetail, TicketListItem, TicketTimeline } from "@/modules/tickets/service";
import type { TicketViewItem } from "@/modules/tickets/views";
import type { TimeEntryFilter } from "@/modules/time/schemas";
import type { TimeEntryList, TimerList } from "@/modules/time/service";
import { apiFetch } from "./api";

/** Typen, wie sie beim Client ankommen (Datumswerte als ISO-Strings). */
export type MetaDto = Serialized<Meta>;
export type TicketListItemDto = Serialized<TicketListItem>;
export type TicketListDto = { items: TicketListItemDto[]; total: number; page: number; pageSize: number };
export type TicketDto = Serialized<TicketDetail>;
export type TimelineDto = Serialized<TicketTimeline>;
export type ViewDto = Serialized<TicketViewItem>;
export type TimersDto = Serialized<TimerList>;
export type TimeEntriesDto = Serialized<TimeEntryList>;
export type NotificationsDto = Serialized<NotificationList>;
export type OrganizationListItemDto = Serialized<OrganizationListItem>;
export type OrganizationDto = Serialized<OrganizationDetail>;
export type OrganizationOptionsDto = Serialized<OrganizationOptions>;
export type SearchDto = Serialized<GlobalSearchResult>;

export const qk = {
  meta: ["meta"] as const,
  views: ["views"] as const,
  tickets: (params: unknown) => ["tickets", params] as const,
  ticket: (ref: string | number) => ["ticket", String(ref)] as const,
  timeline: (ref: string | number) => ["timeline", String(ref)] as const,
  timers: ["timers"] as const,
  timeEntries: (params: unknown) => ["time-entries", params] as const,
  notifications: ["notifications"] as const,
  organizations: (params: unknown) => ["organizations", params] as const,
  organization: (id: string) => ["organization", id] as const,
  organizationOptions: (id: string) => ["organization-options", id] as const,
};

export function showError(error: unknown): void {
  toast.error(error instanceof Error ? error.message : "Unbekannter Fehler.");
}

/** Nach Änderungen an Tickets: Listen, Zähler und die betroffene Detailansicht neu laden. */
export function invalidateTicket(qc: QueryClient, ref?: string | number): void {
  void qc.invalidateQueries({ queryKey: ["tickets"] });
  void qc.invalidateQueries({ queryKey: qk.views });
  if (ref !== undefined) {
    void qc.invalidateQueries({ queryKey: qk.ticket(ref) });
    void qc.invalidateQueries({ queryKey: qk.timeline(ref) });
    void qc.invalidateQueries({ queryKey: ["ticket-tasks", String(ref)] });
    // Empfängervorschläge und CC des Antwort-Editors hängen an Ansprechpartner und CC-Liste des Tickets.
    void qc.invalidateQueries({ queryKey: ["ticket-mail", String(ref)] });
  } else {
    void qc.invalidateQueries({ queryKey: ["ticket"] });
    void qc.invalidateQueries({ queryKey: ["timeline"] });
    void qc.invalidateQueries({ queryKey: ["ticket-mail"] });
  }
}

export function useMeta() {
  return useQuery({ queryKey: qk.meta, queryFn: () => apiFetch<MetaDto>("/api/v1/meta"), staleTime: 5 * 60_000 });
}

export function useCan(permission: MetaDto["me"]["permissions"][number]): boolean {
  return useMeta().data?.me.permissions.includes(permission) ?? false;
}

export function useViews() {
  return useQuery({ queryKey: qk.views, queryFn: () => apiFetch<ViewDto[]>("/api/v1/views"), refetchInterval: 60_000 });
}

export type TicketListParams = { viewId?: string; filter: TicketFilter; sort?: TicketSortField; dir?: "asc" | "desc"; page: number; pageSize?: number };

export function useTickets(params: TicketListParams, enabled = true) {
  return useQuery({
    queryKey: qk.tickets(params),
    queryFn: ({ signal }) => apiFetch<TicketListDto>("/api/v1/tickets", { query: { ...params, filter: params.filter }, signal }),
    placeholderData: keepPreviousData,
    refetchInterval: 45_000,
    enabled,
  });
}

export function useTicket(ref: string | number) {
  return useQuery({ queryKey: qk.ticket(ref), queryFn: () => apiFetch<TicketDto>(`/api/v1/tickets/${ref}`), refetchInterval: 60_000 });
}

export function useTimeline(ref: string | number) {
  return useQuery({
    queryKey: qk.timeline(ref),
    queryFn: () => apiFetch<TimelineDto>(`/api/v1/tickets/${ref}/timeline`),
    // Solange eine E-Mail auf den Versand wartet oder gerade gesendet wird, in kurzen, wachsenden Abständen nachsehen,
    // bis ihr Zustand feststeht. Bei verborgenem Tab ruht die Aktualisierung (Standard von React Query).
    refetchInterval: (query) => (query.state.data ? pendingMailPollInterval(query.state.data.comments) : null) ?? 60_000,
  });
}

export function useUpdateTicket(ref: string | number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: UpdateTicketInput) => apiFetch<{ changed: string[] }>(`/api/v1/tickets/${ref}`, { method: "PATCH", body: patch }),
    onSuccess: () => invalidateTicket(qc, ref),
    onError: showError,
  });
}

/** Nachricht anlegen. Fehler zeigt der Editor selbst an (unmittelbar an der Eingabe statt als flüchtige Meldung). */
/** Mitarbeiter, die in einer internen Notiz zu diesem Ticket erwähnt werden können (nur bei Bedarf geladen). */
export function useMentionable(ref: string | number, enabled: boolean) {
  return useQuery({ queryKey: ["tickets", String(ref), "mentionable"], queryFn: () => apiFetch<MentionCandidate[]>(`/api/v1/tickets/${ref}/mentionable`), enabled, staleTime: 5 * 60_000 });
}

export function useAddComment(ref: string | number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateCommentInput) => apiFetch<{ id: string; visibility: "PUBLIC" | "INTERNAL"; mailMessageId: string | null }>(`/api/v1/tickets/${ref}/comments`, { method: "POST", body: input }),
    onSuccess: (result) => {
      invalidateTicket(qc, ref);
      // Zähler der wartenden E-Mails (Navigation, Ausgang) folgen dem Versand.
      if (result.mailMessageId) void qc.invalidateQueries({ queryKey: ["mail"] });
    },
  });
}

export function useBulkUpdate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: BulkUpdateInput) => apiFetch<{ updated: number; skipped: { id: string; reason: string }[] }>("/api/v1/tickets/bulk", { method: "POST", body: input }),
    onSuccess: (result) => {
      invalidateTicket(qc);
      if (result.skipped.length) toast.warning(`${result.updated} geändert, ${result.skipped.length} übersprungen: ${result.skipped[0]!.reason}`);
      else toast.success(`${result.updated} ${result.updated === 1 ? "Ticket" : "Tickets"} geändert`);
    },
    onError: showError,
  });
}

export function useTimers() {
  return useQuery({ queryKey: qk.timers, queryFn: () => apiFetch<TimersDto>("/api/v1/timers"), refetchInterval: 60_000 });
}

export function useTimeEntries(params: { filter: TimeEntryFilter; page?: number; pageSize?: number }, enabled = true) {
  return useQuery({
    queryKey: qk.timeEntries(params),
    queryFn: () => apiFetch<TimeEntriesDto>("/api/v1/time-entries", { query: params }),
    placeholderData: keepPreviousData,
    enabled,
  });
}

/** Nach Änderungen an Zeiten: Buchungen, Timer und Ticketdaten (Summen, Abrechnungsstatus) neu laden. */
export function invalidateTime(qc: QueryClient, ticketRef?: string | number): void {
  void qc.invalidateQueries({ queryKey: ["time-entries"] });
  void qc.invalidateQueries({ queryKey: qk.timers });
  void qc.invalidateQueries({ queryKey: ["exports"] });
  void qc.invalidateQueries({ queryKey: ["organization"] });
  // Direktverbindungen von TeamViewer: gebucht bzw. nach dem Löschen der Buchung wieder offen.
  void qc.invalidateQueries({ queryKey: ["remote-connections"] });
  invalidateTicket(qc, ticketRef);
}

export function useNotifications() {
  return useQuery({ queryKey: qk.notifications, queryFn: () => apiFetch<NotificationsDto>("/api/v1/notifications"), refetchInterval: 30_000 });
}

export function useOrganizations(params: { q?: string; includeInactive?: boolean }) {
  return useQuery({
    queryKey: qk.organizations(params),
    queryFn: () => apiFetch<OrganizationListItemDto[]>("/api/v1/organizations", { query: params }),
    placeholderData: keepPreviousData,
  });
}

export function useOrganization(id: string) {
  return useQuery({ queryKey: qk.organization(id), queryFn: () => apiFetch<OrganizationDto>(`/api/v1/organizations/${id}`) });
}

export function useOrganizationOptions(id: string | null | undefined) {
  return useQuery({
    queryKey: qk.organizationOptions(id ?? ""),
    queryFn: () => apiFetch<OrganizationOptionsDto>(`/api/v1/organizations/${id}/options`),
    enabled: Boolean(id),
    staleTime: 60_000,
  });
}
