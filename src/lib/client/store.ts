"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { CommentKind } from "@/modules/tickets/schemas";

export type TicketTab = { number: number; subject: string };
export type Draft = { kind: CommentKind; html: string };

type WorkspaceState = {
  /** Benutzer, dem Tabs und Entwürfe gehören. Meldet sich jemand anderes an, wird alles verworfen. */
  ownerId: string | null;
  /** Parallel geöffnete Tickets (Tab-Leiste). */
  tabs: TicketTab[];
  /** Ungesendete Entwürfe je Ticketnummer – bleiben beim Tabwechsel und Neuladen erhalten. */
  drafts: Record<number, Draft>;
  /** Zuletzt geöffnete Listen-URL, damit der Listen-Tab dorthin zurückführt. */
  lastListUrl: string;
  openTab: (tab: TicketTab) => void;
  closeTab: (number: number) => void;
  setDraft: (number: number, draft: Draft | null) => void;
  setLastListUrl: (url: string) => void;
  /** Übernimmt den Zustand für den angemeldeten Benutzer bzw. verwirft den eines anderen. */
  claim: (userId: string) => void;
  /** Verwirft Tabs und Entwürfe (beim Abmelden). */
  reset: () => void;
};

const EMPTY = { ownerId: null, tabs: [] as TicketTab[], drafts: {} as Record<number, Draft>, lastListUrl: "/tickets" };

const MAX_TABS = 12;

export const useWorkspace = create<WorkspaceState>()(
  persist(
    (set) => ({
      ...EMPTY,
      claim: (userId) => set((s) => (s.ownerId === userId ? s : { ...EMPTY, ownerId: userId })),
      reset: () => set({ ...EMPTY }),
      openTab: (tab) =>
        set((s) => {
          const existing = s.tabs.find((t) => t.number === tab.number);
          if (existing) return existing.subject === tab.subject ? s : { tabs: s.tabs.map((t) => (t.number === tab.number ? tab : t)) };
          return { tabs: [...s.tabs, tab].slice(-MAX_TABS) };
        }),
      closeTab: (number) => set((s) => ({ tabs: s.tabs.filter((t) => t.number !== number) })),
      setDraft: (number, draft) =>
        set((s) => {
          const drafts = { ...s.drafts };
          if (draft) drafts[number] = draft;
          else delete drafts[number];
          return { drafts };
        }),
      setLastListUrl: (lastListUrl) => set({ lastListUrl }),
    }),
    { name: "sd-workspace-v1", version: 1 },
  ),
);
