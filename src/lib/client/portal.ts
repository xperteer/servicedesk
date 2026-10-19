"use client";

import { useQuery } from "@tanstack/react-query";
import type { PortalStatus } from "@/lib/labels";
import type { Serialized } from "@/lib/utils";
import type { PortalArticle, PortalArticleList, PortalTicketDetail, PortalTicketList } from "@/modules/portal/service";
import { ApiError, toError } from "./api";

/**
 * Client des Kundenportals (/api/portal). Eigener Weg statt `apiFetch`: Bei abgelaufener Sitzung geht es zur Anmeldung
 * des Portals, nie zur Anmeldung der Mitarbeiter.
 */
export async function portalFetch<T>(path: string, options: { method?: "GET" | "POST"; body?: FormData; query?: Record<string, string | number | undefined>; loginPath: string }): Promise<T> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(options.query ?? {})) if (value !== undefined && value !== "") params.set(key, String(value));
  const qs = params.toString();
  const res = await fetch(qs ? `${path}?${qs}` : path, { method: options.method ?? "GET", body: options.body, credentials: "same-origin" });
  if (res.status === 401 && typeof window !== "undefined") {
    // Sitzung abgelaufen: zur Anmeldung des Portals (bewusst vollständiger Seitenwechsel), danach zurück.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign(`${options.loginPath}?returnTo=${encodeURIComponent(window.location.pathname + window.location.search)}`);
    throw new ApiError("Sitzung abgelaufen.", 401, "unauthorized");
  }
  if (!res.ok) throw await toError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export type PortalTicketListDto = Serialized<PortalTicketList>;
export type PortalTicketDto = Serialized<PortalTicketDetail>;
export type PortalArticleListDto = Serialized<PortalArticleList>;
export type PortalArticleDto = Serialized<PortalArticle>;
export type { PortalStatus };

export const portalKeys = {
  tickets: (status: string, q: string, page: number) => ["portal", "tickets", status, q, page] as const,
  ticket: (number: number) => ["portal", "ticket", number] as const,
  articles: (q: string) => ["portal", "articles", q] as const,
  article: (number: number) => ["portal", "article", number] as const,
};

export function usePortalTickets(loginPath: string, status: "open" | "done" | "all", q: string, page: number) {
  return useQuery({
    queryKey: portalKeys.tickets(status, q, page),
    queryFn: () => portalFetch<PortalTicketListDto>("/api/portal/tickets", { query: { status, q, page }, loginPath }),
    placeholderData: (previous) => previous,
  });
}

export function usePortalTicket(loginPath: string, number: number) {
  return useQuery({
    queryKey: portalKeys.ticket(number),
    queryFn: () => portalFetch<PortalTicketDto | { mergedInto: number }>(`/api/portal/tickets/${number}`, { loginPath }),
  });
}

export function usePortalArticles(loginPath: string, q: string) {
  return useQuery({
    queryKey: portalKeys.articles(q),
    queryFn: () => portalFetch<PortalArticleListDto>("/api/portal/knowledge", { query: { q }, loginPath }),
    placeholderData: (previous) => previous,
  });
}

export function usePortalArticle(loginPath: string, number: number) {
  return useQuery({ queryKey: portalKeys.article(number), queryFn: () => portalFetch<PortalArticleDto>(`/api/portal/knowledge/${number}`, { loginPath }) });
}
