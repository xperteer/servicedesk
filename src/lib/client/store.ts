"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { CommentKind } from "@/modules/tickets/schemas";

export type TicketTab = { number: number; subject: string };
/** `startedAt`: Beginn des Entwurfs (ISO) – für die Kollisionserkennung („Neue Antwort von … seit Sie begonnen haben“). */
export type Draft = { kind: CommentKind; html: string; startedAt?: string };
/**
 * Vom Mitarbeiter geänderte Versandangaben einer öffentlichen Antwort. Nicht gesetzte Felder folgen den
 * Vorgaben des Tickets (Ansprechpartner, CC-Liste).
 */
export type MailDraft = { send?: boolean; to?: string[]; cc?: string[] };

type WorkspaceState = {
  /** Benutzer, dem Tabs und Entwürfe gehören. Meldet sich jemand anderes an, wird alles verworfen. */
  ownerId: string | null;
  /** Parallel geöffnete Tickets (Tab-Leiste). */
  tabs: TicketTab[];
  /** Ungesendete Entwürfe je Ticketnummer – bleiben beim Tabwechsel und Neuladen erhalten. */
  drafts: Record<number, Draft>;
  /** Geänderte Empfänger und Versandwahl je Ticketnummer – bleiben wie die Entwürfe beim Tabwechsel erhalten. */
  mailDrafts: Record<number, MailDraft>;
  /** Zuletzt geöffnete Listen-URL, damit der Listen-Tab dorthin zurückführt. */
  lastListUrl: string;
  openTab: (tab: TicketTab) => void;
  closeTab: (number: number) => void;
  setDraft: (number: number, draft: Draft | null) => void;
  setMailDraft: (number: number, draft: MailDraft | null) => void;
  setLastListUrl: (url: string) => void;
  /** Übernimmt den Zustand für den angemeldeten Benutzer bzw. verwirft den eines anderen. */
  claim: (userId: string) => void;
  /** Verwirft Tabs und Entwürfe (beim Abmelden). */
  reset: () => void;
};

const EMPTY = { ownerId: null, tabs: [] as TicketTab[], drafts: {} as Record<number, Draft>, mailDrafts: {} as Record<number, MailDraft>, lastListUrl: "/tickets" };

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
      setMailDraft: (number, draft) =>
        set((s) => {
          const mailDrafts = { ...s.mailDrafts };
          if (draft && Object.keys(draft).length > 0) mailDrafts[number] = draft;
          else delete mailDrafts[number];
          return { mailDrafts };
        }),
      setLastListUrl: (lastListUrl) => set({ lastListUrl }),
    }),
    { name: "sd-workspace-v1", version: 1 },
  ),
);
