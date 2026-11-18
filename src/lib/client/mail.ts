"use client";

import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { pendingMailPollInterval } from "@/lib/mail-ui";
import type { Serialized } from "@/lib/utils";
import type { MailSettings, MailStatus, MailTestStep } from "@/modules/mail/admin";
import type { TicketMailInfo } from "@/modules/mail/compose";
import type { TicketForwardInfo } from "@/modules/mail/forward";
import type { ForwardTargetItem } from "@/modules/mail/forward-targets";
import type { OutboundList } from "@/modules/mail/outbound";
import type { AssignMailInput, ForwardTargetInput, MailSettingsInput, ReplyTemplateInput, TriageStatus } from "@/modules/mail/schemas";
import type { ForwardTicketInput } from "@/modules/tickets/schemas";
import type { ReplyTemplateItem, ReplyTemplateOption } from "@/modules/mail/templates";
import type { MailMessageDetail, TriageList } from "@/modules/mail/triage";
import { apiFetch } from "./api";
import { invalidateTicket, showError } from "./queries";

/** Abfragen und Änderungen der E-Mail-Anbindung (siehe docs/API.md, Abschnitt „E-Mail (Phase 2)“). */

export type MailStatusDto = Serialized<MailStatus>;
export type TicketMailDto = Serialized<TicketMailInfo>;
export type TicketForwardDto = Serialized<TicketForwardInfo>;
export type ForwardTargetDto = Serialized<ForwardTargetItem>;
export type MailMessageDto = Serialized<MailMessageDetail>;
export type TriageListDto = Serialized<TriageList>;
export type TriageItemDto = TriageListDto["items"][number];
export type OutboxListDto = Serialized<OutboundList>;
export type OutboxItemDto = OutboxListDto["items"][number];
/** Zustände ausgehender E-Mails (Filter von `GET /mail/outbox`). */
export type OutboxStatus = "FAILED" | "QUEUED" | "SENDING" | "SENT";
export type ReplyTemplateOptionDto = Serialized<ReplyTemplateOption>;
export type ReplyTemplateDto = Serialized<ReplyTemplateItem>;
export type MailSettingsDto = Serialized<MailSettings>;
export type MailTestResultDto = { ok: boolean; steps: MailTestStep[] };
export type AssignResultDto = { mailMessageId: string; ticketId: string; ticketNumber: number; commentId: string; createdTicket: boolean; alreadyAssigned: boolean };
export type ReprocessResultDto = { id: string; status: string; statusReason: string | null; outcome: "ticket" | "reply" | "forward_reply" | "unassigned" | "ignored" | "bounce"; ticketId: string | null; ticketNumber: number | null };
export type { TriageStatus };

export const mailKeys = {
  all: ["mail"] as const,
  status: ["mail", "status"] as const,
  ticket: (ref: string | number) => ["ticket-mail", String(ref)] as const,
  message: (id: string) => ["mail", "message", id] as const,
  inbox: (status: TriageStatus) => ["mail", "inbox", status] as const,
  outbox: (status: OutboxStatus) => ["mail", "outbox", status] as const,
  templates: ["reply-templates"] as const,
  settings: ["admin", "mail-settings"] as const,
  adminTemplates: ["admin", "reply-templates"] as const,
  forward: (ref: string | number) => ["ticket-forward", String(ref)] as const,
  adminForwardTargets: ["admin", "forward-targets"] as const,
};

/** Nach Änderungen an E-Mails: Zähler, Listen und geöffnete Nachrichten neu laden. */
export function invalidateMail(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: mailKeys.all });
  void qc.invalidateQueries({ queryKey: ["notifications"] });
}

/** Zustand der Anbindung und Zähler; wird wie die Benachrichtigungen regelmäßig aktualisiert. */
export function useMailStatus() {
  return useQuery({ queryKey: mailKeys.status, queryFn: () => apiFetch<MailStatusDto>("/api/v1/mail/status"), refetchInterval: 30_000 });
}

/** Wird gerade abgerufen und gesendet? (eingerichtet und nicht pausiert) */
export function mailIsActive(status: MailStatusDto | undefined): boolean {
  return Boolean(status?.enabled && status.mailbox?.isActive);
}

/** Wie viele E-Mails brauchen die Aufmerksamkeit des Benutzers? */
export function mailAttentionCount(status: MailStatusDto | undefined): number {
  if (!status) return 0;
  return status.counts.unassigned + status.counts.failedInbound + status.counts.failedOutbound;
}

/** Soll der Bereich „E-Mail-Eingang“ in der Navigation erscheinen? */
export function showMailInbox(status: MailStatusDto | undefined): boolean {
  if (!status) return false;
  // Ohne eingerichtete Anbindung nur, solange noch etwas zu erledigen ist.
  if (status.canTriage && (status.enabled || status.counts.unassigned + status.counts.failedInbound > 0)) return true;
  return status.counts.failedOutbound > 0;
}

/** Angaben für den Antwort-Editor: Empfänger, CC, Betreff- und Signaturvorschau. */
export function useTicketMail(ref: string | number, enabled = true) {
  return useQuery({ queryKey: mailKeys.ticket(ref), queryFn: () => apiFetch<TicketMailDto>(`/api/v1/tickets/${ref}/mail`), enabled, staleTime: 30_000 });
}

/** Angaben für den Weiterleitungs-Editor: Ziele, zitierbare Nachrichten, Anhänge, Betreff- und Signaturvorschau. */
export function useTicketForward(ref: string | number, enabled = true) {
  return useQuery({ queryKey: mailKeys.forward(ref), queryFn: () => apiFetch<TicketForwardDto>(`/api/v1/tickets/${ref}/forward`), enabled, staleTime: 30_000 });
}

/** Ticket an Dritte weiterleiten (interne Nachricht im Verlauf, E-Mail nur an die bestätigten Empfänger). */
export function useForwardTicket(ref: string | number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: ForwardTicketInput) => apiFetch<{ id: string; visibility: "INTERNAL"; mailMessageId: string }>(`/api/v1/tickets/${ref}/forward`, { method: "POST", body: input }),
    onSuccess: () => {
      invalidateTicket(qc, ref);
      void qc.invalidateQueries({ queryKey: mailKeys.forward(ref) });
      void qc.invalidateQueries({ queryKey: ["mail"] });
    },
  });
}

export function useReplyTemplates(enabled = true) {
  return useQuery({ queryKey: mailKeys.templates, queryFn: () => apiFetch<ReplyTemplateOptionDto[]>("/api/v1/reply-templates"), enabled, staleTime: 60_000 });
}

/** Einzelne E-Mail mit vollständigem, vom Server bereinigtem Inhalt. */
export function useMailMessage(id: string | null | undefined) {
  return useQuery({
    queryKey: mailKeys.message(id ?? ""),
    queryFn: () => apiFetch<MailMessageDto>(`/api/v1/mail/messages/${id}`),
    enabled: Boolean(id),
    // Eine wartende oder gerade gesendete E-Mail wechselt ihren Zustand von selbst – bis dahin nachsehen.
    refetchInterval: (query) => {
      const m = query.state.data;
      if (!m || m.direction !== "OUTBOUND") return false;
      return pendingMailPollInterval([{ createdAt: m.nextAttemptAt ?? new Date(query.state.dataUpdatedAt).toISOString(), mail: { status: m.status, nextAttemptAt: m.nextAttemptAt } }]) ?? false;
    },
  });
}

const PAGE_SIZE = 30;

export function useMailInbox(status: TriageStatus, enabled = true) {
  return useInfiniteQuery({
    queryKey: mailKeys.inbox(status),
    queryFn: ({ pageParam }) => apiFetch<TriageListDto>("/api/v1/mail/inbox", { query: { status, limit: PAGE_SIZE, cursor: pageParam } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled,
    refetchInterval: 60_000,
  });
}

export function useMailOutbox(status: OutboxStatus, enabled = true) {
  return useInfiniteQuery({
    queryKey: mailKeys.outbox(status),
    queryFn: ({ pageParam }) => apiFetch<OutboxListDto>("/api/v1/mail/outbox", { query: { status, limit: PAGE_SIZE, cursor: pageParam } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled,
    // Wartende und gerade gesendete E-Mails wechseln ihren Zustand von selbst.
    refetchInterval: status === "QUEUED" || status === "SENDING" ? 10_000 : 60_000,
  });
}

/** Darstellung einer übernommenen E-Mail neu aus dem Postfach laden (farbiger Text, Antworten im zitierten Text). */
export function useRefreshMail(ticketRef?: string | number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (messageId: string) => apiFetch<{ id: string; changed: boolean; commentChanged: boolean }>(`/api/v1/mail/messages/${messageId}/refresh`, { method: "POST" }),
    onSuccess: () => {
      invalidateMail(qc);
      invalidateTicket(qc, ticketRef);
    },
    onError: showError,
  });
}

/** Fehlgeschlagene ausgehende E-Mail erneut senden (unveränderte Empfänger, unveränderter Inhalt). */
export function useRetryMail(ticketRef?: string | number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (messageId: string) => apiFetch<{ id: string; status: "QUEUED" }>(`/api/v1/mail/messages/${messageId}/retry`, { method: "POST" }),
    onSuccess: () => {
      invalidateMail(qc);
      invalidateTicket(qc, ticketRef);
    },
    onError: (error) => {
      showError(error);
      // Der Zustand hat sich womöglich inzwischen geändert (bereits erneut gesendet, Anbindung pausiert).
      invalidateMail(qc);
      invalidateTicket(qc, ticketRef);
    },
  });
}

export function useAssignMail() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: AssignMailInput }) => apiFetch<AssignResultDto>(`/api/v1/mail/messages/${id}/assign`, { method: "POST", body: input }),
    onSuccess: () => {
      invalidateMail(qc);
      invalidateTicket(qc);
      void qc.invalidateQueries({ queryKey: ["organization"] });
      void qc.invalidateQueries({ queryKey: ["organizations"] });
      void qc.invalidateQueries({ queryKey: ["organization-options"] });
    },
    // Abgelehnt, weil z. B. jemand anderes die E-Mail inzwischen bearbeitet hat: Listen und Zustand neu laden.
    onError: () => invalidateMail(qc),
  });
}

export function useIgnoreMail() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason?: string }) => apiFetch<{ id: string; status: "IGNORED" }>(`/api/v1/mail/messages/${id}/ignore`, { method: "POST", body: reason ? { reason } : {} }),
    onSettled: () => invalidateMail(qc),
  });
}

export function useReprocessMail() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch<ReprocessResultDto>(`/api/v1/mail/messages/${id}/reprocess`, { method: "POST" }),
    onSuccess: () => {
      invalidateMail(qc);
      invalidateTicket(qc);
    },
    onError: () => invalidateMail(qc),
  });
}

// ───────────── Verwaltung ─────────────

export function useMailSettings(enabled = true) {
  return useQuery({ queryKey: mailKeys.settings, queryFn: () => apiFetch<MailSettingsDto>("/api/v1/admin/mail/settings"), enabled });
}

export function useUpdateMailSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: MailSettingsInput) => apiFetch<MailSettingsDto>("/api/v1/admin/mail/settings", { method: "PATCH", body: patch }),
    onSuccess: (settings) => {
      qc.setQueryData(mailKeys.settings, settings);
      void qc.invalidateQueries({ queryKey: mailKeys.status });
      void qc.invalidateQueries({ queryKey: ["ticket-mail"] });
    },
  });
}

export function useAdminReplyTemplates() {
  return useQuery({ queryKey: mailKeys.adminTemplates, queryFn: () => apiFetch<ReplyTemplateDto[]>("/api/v1/admin/reply-templates") });
}

export function invalidateReplyTemplates(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: mailKeys.adminTemplates });
  void qc.invalidateQueries({ queryKey: mailKeys.templates });
}

export type ReplyTemplatePatch = Partial<ReplyTemplateInput>;

export function useAdminForwardTargets() {
  return useQuery({ queryKey: mailKeys.adminForwardTargets, queryFn: () => apiFetch<ForwardTargetDto[]>("/api/v1/admin/forward-targets") });
}

export function invalidateForwardTargets(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: mailKeys.adminForwardTargets });
  void qc.invalidateQueries({ queryKey: ["ticket-forward"] });
}

export type ForwardTargetPatch = Partial<ForwardTargetInput>;
