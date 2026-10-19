"use client";

import * as React from "react";
import { portalHref } from "@/lib/portal-host";

export type PortalMe = { name: string; email: string; organizationName: string; seesAllCompanyTickets: boolean };

type PortalContextValue = {
  /** "" auf dem eigenen Host des Portals, sonst "/portal" (Entwicklung und Tests). */
  prefix: "" | "/portal";
  me: PortalMe | null;
};

const PortalContext = React.createContext<PortalContextValue>({ prefix: "", me: null });

export function PortalProvider({ prefix, me, children }: PortalContextValue & { children: React.ReactNode }) {
  const value = React.useMemo(() => ({ prefix, me }), [prefix, me]);
  return <PortalContext.Provider value={value}>{children}</PortalContext.Provider>;
}

/** Pfade des Portals aus Sicht des Browsers und der angemeldete Ansprechpartner. */
export function usePortal() {
  const { prefix, me } = React.useContext(PortalContext);
  return React.useMemo(() => ({ prefix, me, href: (path: string) => portalHref(path, prefix), loginPath: portalHref("/anmelden", prefix) }), [prefix, me]);
}
