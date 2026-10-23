"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Eye, PenLine } from "lucide-react";
import * as React from "react";
import { apiFetch } from "@/lib/client/api";
import type { PresenceView } from "@/modules/presence/service";

export type TypingKind = "reply" | "note" | null;

/** Herzschlag alle 15 s (und sofort bei Beginn bzw. Ende des Schreibens), Abfrage der anderen alle 10 s. */
const HEARTBEAT_MS = 15_000;
const POLL_MS = 10_000;

const presenceKey = (number: number) => ["tickets", String(number), "presence"] as const;

/**
 * Anwesenheit im Ticket (Kollisionserkennung): meldet „ich bin hier“ bzw. „ich schreibe“ und liefert, wer das Ticket
 * außerdem geöffnet hat. Nur Information – nichts davon wird gespeichert oder als Arbeitszeit gewertet.
 */
export function useTicketPresence(number: number, typing: TypingKind, enabled: boolean): PresenceView | undefined {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: presenceKey(number),
    queryFn: () => apiFetch<PresenceView>(`/api/v1/tickets/${number}/presence`),
    refetchInterval: POLL_MS,
    enabled,
    retry: false,
  });

  React.useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    const beat = () => {
      // Verborgener Tab: kein Herzschlag – nach 40 s gilt man als gegangen.
      if (document.visibilityState === "hidden") return;
      apiFetch<PresenceView>(`/api/v1/tickets/${number}/presence`, { method: "POST", body: { typing } })
        .then((view) => {
          if (!stopped) qc.setQueryData(presenceKey(number), view);
        })
        .catch(() => undefined);
    };
    beat();
    const timer = setInterval(beat, HEARTBEAT_MS);
    document.addEventListener("visibilitychange", beat);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", beat);
    };
  }, [number, typing, enabled, qc]);

  // Beim Verlassen des Tickets abmelden (auch beim Schließen des Tabs: keepalive).
  React.useEffect(() => {
    if (!enabled) return;
    const leave = () => void fetch(`/api/v1/tickets/${number}/presence`, { method: "DELETE", keepalive: true, credentials: "same-origin" }).catch(() => undefined);
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, [number, enabled]);

  return query.data;
}

function names(list: { name: string }[]): string {
  const all = list.map((p) => p.name.split(" ")[0] ?? p.name);
  return all.length <= 2 ? all.join(" und ") : `${all.slice(0, -1).join(", ")} und ${all.at(-1)}`;
}

/** Hinweis über dem Editor: wer das Ticket außerdem geöffnet hat und wer gerade schreibt. */
export function PresenceBar({ presence }: { presence: PresenceView | undefined }) {
  if (!presence?.available || presence.others.length === 0) return null;
  const replying = presence.others.filter((p) => p.typing === "reply");
  const noting = presence.others.filter((p) => p.typing === "note");
  const viewing = presence.others.filter((p) => !p.typing);
  return (
    <div role="status" aria-live="polite" data-testid="presence-bar" className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-0.5 border-t border-line bg-accent-soft/60 px-4 py-1.5 text-[12px] text-ink-2 max-sm:px-3">
      {replying.length ? (
        <span className="inline-flex items-center gap-1.5 font-medium text-accent">
          <PenLine className="size-3.5" />
          {names(replying)} {replying.length === 1 ? "schreibt" : "schreiben"} eine Antwort
          <span className="typing-dots" aria-hidden>
            <span />
            <span />
            <span />
          </span>
        </span>
      ) : null}
      {noting.length ? (
        <span className="inline-flex items-center gap-1.5 text-ink-2">
          <PenLine className="size-3.5" /> {names(noting)} {noting.length === 1 ? "schreibt" : "schreiben"} eine interne Notiz …
        </span>
      ) : null}
      {viewing.length ? (
        <span className="inline-flex items-center gap-1.5">
          <Eye className="size-3.5" /> {names(viewing)} {viewing.length === 1 ? "sieht" : "sehen"} sich das Ticket an
        </span>
      ) : null}
    </div>
  );
}
