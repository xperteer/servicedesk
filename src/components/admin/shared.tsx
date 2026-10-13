"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as React from "react";
import { toast } from "sonner";
import { apiFetch } from "@/lib/client/api";

/** Gemeinsame Bausteine der Verwaltungsbereiche. */

export const th = "font-medium";
export const headRow = "h-8 border-b border-line text-[12px] text-ink-3";
export const bodyRow = "h-10 border-b border-line last:border-b-0";

export function Panel({ title, description, action, children }: { title: string; description: React.ReactNode; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-line bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
        <div className="min-w-0">
          <h2 className="font-semibold">{title}</h2>
          <p className="text-[12px] text-ink-2">{description}</p>
        </div>
        {action}
      </div>
      <div className="overflow-x-auto">{children}</div>
    </section>
  );
}

export function useAdminList<T>(key: string, path: string) {
  return useQuery({ queryKey: ["admin", key], queryFn: () => apiFetch<T>(path) });
}

export function useSave(key: string, onDone: () => void, message: string) {
  const qc = useQueryClient();
  return {
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["admin", key] });
      void qc.invalidateQueries({ queryKey: ["meta"] });
      toast.success(message);
      onDone();
    },
  };
}
