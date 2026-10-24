"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Serialized } from "@/lib/utils";
import type { AiCostOverview, AiSettingsView, AiTestStep } from "@/modules/ai/admin";
import type { ApplyField, TicketAnalysisView } from "@/modules/ai/analysis";
import type { CopilotDraft, CopilotStatus } from "@/modules/ai/copilot";
import type { DraftRequestInput, RewriteRequestInput } from "@/modules/ai/copilot-schema";
import type { AiPolicyInput, AiPricesInput, AiSettingsInput, FeedbackInput } from "@/modules/ai/schemas";
import type { KnowledgeArticleView, KnowledgeList } from "@/modules/knowledge/service";
import type { CreateKnowledgeInput, KnowledgeListQuery, UpdateKnowledgeInput } from "@/modules/knowledge/schemas";
import type { SimilarItem } from "@/modules/search/similar";
import { apiFetch } from "./api";
import { invalidateTicket, qk } from "./queries";

/** Abfragen und Änderungen der KI-Funktionen und Wissensartikel (siehe docs/API.md, Abschnitt „KI“). */

export type AiSettingsDto = Serialized<AiSettingsView>;
export type AiCostsDto = Serialized<AiCostOverview>;
export type AiTestResultDto = { ok: boolean; steps: AiTestStep[] };
export type TicketAnalysisDto = Serialized<TicketAnalysisView>;
export type SimilarDto = { items: SimilarItem[]; semantic: boolean };
export type KnowledgeListDto = Serialized<KnowledgeList>;
export type KnowledgeArticleDto = Serialized<KnowledgeArticleView>;

export const aiKeys = {
  settings: ["admin", "ai"] as const,
  costs: (month: string) => ["admin", "ai", "costs", month] as const,
  analysis: (ref: string | number) => ["ticket-analysis", String(ref)] as const,
  similar: (ref: string | number) => ["ticket-similar", String(ref)] as const,
  copilot: (ref: string | number) => ["ticket-copilot", String(ref)] as const,
  knowledge: (query: unknown) => ["knowledge", query] as const,
  article: (id: string) => ["knowledge-article", id] as const,
};

// ───────────── Verwaltung ─────────────

export function useAiSettings() {
  return useQuery({
    queryKey: aiKeys.settings,
    queryFn: () => apiFetch<AiSettingsDto>("/api/v1/admin/ai"),
    // Solange Einträge auf ein Embedding warten, den Stand des Index regelmäßig nachladen.
    refetchInterval: (query) => (query.state.data?.enabled && query.state.data.index.pending > 0 ? 15_000 : false),
  });
}

export function useUpdateAiSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: AiSettingsInput) => apiFetch<AiSettingsDto>("/api/v1/admin/ai", { method: "PATCH", body: patch }),
    onSuccess: (data) => {
      qc.setQueryData(aiKeys.settings, data);
      void qc.invalidateQueries({ queryKey: qk.meta });
      void qc.invalidateQueries({ queryKey: ["ticket-analysis"] });
      void qc.invalidateQueries({ queryKey: ["ticket-copilot"] });
    },
  });
}

export function useTestAi() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (target: "llm" | "embeddings") => apiFetch<AiTestResultDto>("/api/v1/admin/ai/test", { method: "POST", body: { target } }),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["admin", "ai", "costs"] }),
  });
}

export function useUpdateAiPrices() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: AiPricesInput) => apiFetch<AiSettingsDto>("/api/v1/admin/ai/prices", { method: "PUT", body: input }),
    onSuccess: (data) => {
      qc.setQueryData(aiKeys.settings, data);
      void qc.invalidateQueries({ queryKey: ["admin", "ai", "costs"] });
    },
  });
}

export function useAiCosts(month: string) {
  return useQuery({ queryKey: aiKeys.costs(month), queryFn: () => apiFetch<AiCostsDto>("/api/v1/admin/ai/costs", { query: { month } }), placeholderData: keepPreviousData });
}

export function useReindexAi() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiFetch<{ marked: number }>("/api/v1/admin/ai/reindex", { method: "POST" }),
    onSettled: () => void qc.invalidateQueries({ queryKey: aiKeys.settings }),
  });
}

export function useSetAiPolicy(organizationId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: AiPolicyInput) => apiFetch<{ aiProcessing: string }>(`/api/v1/organizations/${organizationId}/ai-policy`, { method: "PUT", body: input }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.organization(organizationId) });
      void qc.invalidateQueries({ queryKey: ["ticket-analysis"] });
      void qc.invalidateQueries({ queryKey: ["ticket-copilot"] });
    },
  });
}

// ───────────── Ticket ─────────────

export function useTicketAnalysis(ref: string | number, enabled = true) {
  return useQuery({
    queryKey: aiKeys.analysis(ref),
    queryFn: () => apiFetch<TicketAnalysisDto>(`/api/v1/tickets/${ref}/analysis`),
    enabled,
    // Läuft eine Analyse, alle 2 s nachsehen; sonst selten (z. B. automatische Analyse eines neuen Tickets).
    refetchInterval: (query) => (query.state.data?.analysis?.status === "PENDING" ? 2_000 : query.state.data && !query.state.data.analysis && query.state.data.autoAnalysis ? 5_000 : 60_000),
  });
}

export function useRequestAnalysis(ref: string | number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiFetch<{ id: string; version: number }>(`/api/v1/tickets/${ref}/analysis`, { method: "POST" }),
    onSettled: () => void qc.invalidateQueries({ queryKey: aiKeys.analysis(ref) }),
  });
}

export function useApplySuggestion(ref: string | number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ analysisId, field }: { analysisId: string; field: ApplyField }) => apiFetch<{ changed: string[] }>(`/api/v1/tickets/${ref}/analysis/${analysisId}/apply`, { method: "POST", body: { field } }),
    onSuccess: () => {
      invalidateTicket(qc, ref);
      void qc.invalidateQueries({ queryKey: aiKeys.analysis(ref) });
    },
  });
}

export function useAnalysisFeedback(ref: string | number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ analysisId, ...input }: FeedbackInput & { analysisId: string }) => apiFetch(`/api/v1/tickets/${ref}/analysis/${analysisId}/feedback`, { method: "PUT", body: input }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: aiKeys.analysis(ref) }),
  });
}

// ───────────── Copilot ─────────────

export type CopilotStatusDto = Serialized<CopilotStatus>;
export type CopilotDraftDto = CopilotDraft;

export function useCopilotStatus(ref: string | number, enabled = true) {
  return useQuery({ queryKey: aiKeys.copilot(ref), queryFn: () => apiFetch<CopilotStatusDto>(`/api/v1/tickets/${ref}/copilot`), enabled, staleTime: 30_000 });
}

export function useCopilotDraft(ref: string | number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: DraftRequestInput) => apiFetch<CopilotDraftDto>(`/api/v1/tickets/${ref}/copilot/draft`, { method: "POST", body: input }),
    // Budget erreicht, KI inzwischen ausgeschaltet …: der Zustand der Schaltfläche folgt.
    onError: () => void qc.invalidateQueries({ queryKey: aiKeys.copilot(ref) }),
  });
}

export function useCopilotRewrite(ref: string | number) {
  return useMutation({ mutationFn: (input: RewriteRequestInput) => apiFetch<{ text: string }>(`/api/v1/tickets/${ref}/copilot/rewrite`, { method: "POST", body: input }) });
}

export function useDraftFeedback(ref: string | number) {
  return useMutation({ mutationFn: ({ draftId, ...input }: FeedbackInput & { draftId: string }) => apiFetch(`/api/v1/tickets/${ref}/copilot/drafts/${draftId}/feedback`, { method: "PUT", body: input }) });
}

export function useSimilar(ref: string | number, enabled = true) {
  return useQuery({ queryKey: aiKeys.similar(ref), queryFn: () => apiFetch<SimilarDto>(`/api/v1/tickets/${ref}/similar`), enabled, staleTime: 60_000 });
}

export function useKnowledgeDraft(ref: string | number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiFetch<{ id: string; number: number }>(`/api/v1/tickets/${ref}/knowledge-draft`, { method: "POST" }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["knowledge"] }),
  });
}

// ───────────── Wissensartikel ─────────────

export function useKnowledgeList(query: Omit<KnowledgeListQuery, "page"> & { page?: number }) {
  return useQuery({ queryKey: aiKeys.knowledge(query), queryFn: () => apiFetch<KnowledgeListDto>("/api/v1/knowledge", { query }), placeholderData: keepPreviousData });
}

export function useKnowledgeArticle(id: string) {
  return useQuery({ queryKey: aiKeys.article(id), queryFn: () => apiFetch<KnowledgeArticleDto>(`/api/v1/knowledge/${id}`) });
}

export function useSaveKnowledge(id?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateKnowledgeInput | UpdateKnowledgeInput) =>
      id ? apiFetch<{ id: string; number: number }>(`/api/v1/knowledge/${id}`, { method: "PATCH", body: input }) : apiFetch<{ id: string; number: number }>("/api/v1/knowledge", { method: "POST", body: input }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["knowledge"] });
      // Artikel werden über ID oder Nummer geladen – alle geladenen neu holen.
      void qc.invalidateQueries({ queryKey: ["knowledge-article"] });
      void qc.invalidateQueries({ queryKey: ["ticket-similar"] });
    },
  });
}

export function useDeleteKnowledge() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/knowledge/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["knowledge"] });
      void qc.invalidateQueries({ queryKey: ["ticket-similar"] });
    },
  });
}

/** Vorab erstellter Entwurf zur jüngsten Kundennachricht (Einstellung „Antwortentwürfe vorab“). */
export type PreparedDraftDto = Serialized<CopilotDraft & { createdAt: Date }>;
export function usePreparedDraft(ref: string | number, enabled: boolean) {
  return useQuery({
    queryKey: ["tickets", String(ref), "prepared-draft"],
    queryFn: () => apiFetch<{ draft: PreparedDraftDto | null }>(`/api/v1/tickets/${ref}/copilot/prepared`),
    enabled,
    // Der Worker erstellt den Entwurf meist innerhalb von ein bis zwei Minuten nach der Kundennachricht.
    refetchInterval: 60_000,
  });
}

export function useConsumePreparedDraft(ref: string | number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action }: { id: string; action: "inserted" | "dismissed" }) => apiFetch(`/api/v1/tickets/${ref}/copilot/prepared/${id}`, { method: "POST", body: { action } }),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["tickets", String(ref), "prepared-draft"] }),
  });
}
