"use client";

import { useQuery } from "@tanstack/react-query";
import { portalFetch } from "./portal";

export type PortalReleaseNoteDto = {
  id: string;
  product: string;
  version: string;
  title: string;
  summary: string | null;
  sections: { kind: "NEW" | "IMPROVED" | "FIXED" | "SECURITY" | "DEPRECATED"; items: string[] }[];
  publishedAt: string | null;
};

export function usePortalReleaseNotes(loginPath: string) {
  return useQuery({
    queryKey: ["portal", "release-notes"] as const,
    queryFn: () => portalFetch<PortalReleaseNoteDto[]>("/api/portal/release-notes", { loginPath }),
  });
}
