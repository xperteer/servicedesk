"use client";

import { Eye } from "lucide-react";
import Link from "next/link";
import { PortalApiBaseContext } from "@/lib/client/portal";
import type { Lang } from "@/lib/language";
import { PortalProvider, type PortalMe } from "./context";

/**
 * Rahmen der Portal-Vorschau für Mitarbeiter: Hinweisleiste oben, Daten aus /api/v1/portal-preview/<Ansprechpartner>,
 * Links innerhalb der Vorschau und keine Schreibfunktionen (Antworten, „Problem gelöst“, Umfrage, Abmelden).
 */
export function PortalPreviewFrame({
  contactId,
  organizationId,
  me,
  lang,
  portalAccess,
  children,
}: {
  contactId: string;
  organizationId: string;
  me: PortalMe;
  lang: Lang;
  portalAccess: boolean;
  children: React.ReactNode;
}) {
  const base = `/portal-vorschau/${contactId}`;
  return (
    <PortalApiBaseContext.Provider value={{ api: `/api/v1/portal-preview/${contactId}`, attachments: "/api/v1/attachments" }}>
      <div role="status" data-testid="portal-preview-banner" className="sticky top-0 z-50 flex flex-wrap items-center gap-x-3 gap-y-1 bg-warn-soft px-4 py-2 text-[13px] text-ink shadow-[inset_0_-1px_0_var(--line)]">
        <Eye className="size-4 shrink-0 text-warn" aria-hidden />
        <span className="min-w-0">
          <strong className="font-semibold">Vorschau des Kundenportals</strong> als {me.name} ({me.organizationName}) – nur lesend
          {me.seesAllCompanyTickets ? ", sieht alle Tickets der Firma" : ", sieht eigene Tickets"}.
          {portalAccess ? null : <span className="ml-1 font-medium text-warn">Dieser Ansprechpartner hat noch keinen Zugang zum Portal.</span>}
        </span>
        <Link href={`/customers/${organizationId}`} className="ml-auto shrink-0 font-medium text-accent hover:underline">
          Zurück zum Kunden
        </Link>
      </div>
      <PortalProvider prefix={base} me={me} lang={lang} readOnly>
        {children}
      </PortalProvider>
    </PortalApiBaseContext.Provider>
  );
}
