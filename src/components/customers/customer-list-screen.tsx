"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Building2, ImageUp, Plus, Search } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { OrgLogo } from "@/components/common/org-logo";
import { Button } from "@/components/ui/button";
import { Checkbox, Input } from "@/components/ui/input";
import { EmptyState, ErrorNote, Skeleton } from "@/components/ui/misc";
import { toast } from "sonner";
import { apiFetch } from "@/lib/client/api";
import { showError, useCan, useOrganizations } from "@/lib/client/queries";
import { cn } from "@/lib/utils";
import { OrganizationDialog } from "./customer-dialogs";

export function CustomerListScreen() {
  const router = useRouter();
  const canWrite = useCan("customer.write");
  const [text, setText] = React.useState("");
  const [q, setQ] = React.useState("");
  const [includeInactive, setIncludeInactive] = React.useState(false);
  const [createOpen, setCreateOpen] = React.useState(false);
  React.useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const organizations = useOrganizations({ q: q || undefined, includeInactive });
  const items = organizations.data ?? [];

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b border-line bg-surface px-4 py-2">
        <h1 className="text-[15px] font-semibold">Kunden</h1>
        <span className="tnum text-ink-3">{organizations.data ? items.length : ""}</span>
        {canWrite ? (
          <Button variant="primary" size="sm" className="ml-auto" onClick={() => setCreateOpen(true)}>
            <Plus /> Neuer Kunde
          </Button>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-3 border-b border-line bg-surface px-4 py-1.5">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-ink-3" />
          <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Name, Kundennummer oder Ansprechpartner" aria-label="Kunden suchen" className="h-7 w-72 pl-7 text-[12px]" />
        </div>
        <label className="flex items-center gap-1.5 text-[12px] text-ink-2">
          <Checkbox checked={includeInactive} onChange={(e) => setIncludeInactive(e.target.checked)} /> Inaktive anzeigen
        </label>
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-auto bg-surface">
        <ErrorNote error={organizations.error} className="m-3" />
        <table className="w-full border-collapse text-left">
          <thead className="sticky top-0 bg-surface shadow-[inset_0_-1px_0_var(--line)]">
            <tr className="h-8 text-[12px] text-ink-3">
              <th className="pl-4 font-medium">Name</th>
              <th className="w-36 font-medium">Kundennummer</th>
              <th className="hidden w-44 font-medium md:table-cell">Telefon</th>
              <th className="w-36 text-right font-medium">Ansprechpartner</th>
              <th className="w-36 pr-4 text-right font-medium">Offene Tickets</th>
            </tr>
          </thead>
          <tbody>
            {organizations.isLoading
              ? Array.from({ length: 8 }, (_, i) => (
                  <tr key={i} className="h-10 border-b border-line">
                    <td colSpan={5} className="px-4">
                      <Skeleton className="h-4" />
                    </td>
                  </tr>
                ))
              : items.map((o) => (
                  <tr key={o.id} onClick={() => router.push(`/customers/${o.id}`)} className="h-10 cursor-pointer border-b border-line hover:bg-surface-2/70">
                    <td className="pl-4">
                      <span className="flex items-center gap-2">
                        <OrgLogo name={o.name} logoUrl={o.logoUrl} size={20} />
                        <Link href={`/customers/${o.id}`} onClick={(e) => e.stopPropagation()} className={cn("font-medium", !o.isActive && "text-ink-3")}>
                          {o.name}
                        </Link>
                        {!o.isActive ? <span className="text-[12px] text-ink-3">inaktiv</span> : null}
                        {canWrite ? <ListLogoButton organizationId={o.id} organizationName={o.name} /> : null}
                      </span>
                    </td>
                    <td className="tnum text-ink-2">{o.customerNumber ?? "–"}</td>
                    <td className="hidden text-ink-2 md:table-cell">{o.phone ?? "–"}</td>
                    <td className="tnum text-right text-ink-2">{o.contactCount}</td>
                    <td className={cn("tnum pr-4 text-right", o.openTicketCount > 0 ? "font-medium" : "text-ink-3")}>{o.openTicketCount}</td>
                  </tr>
                ))}
          </tbody>
        </table>
        {organizations.isSuccess && items.length === 0 ? (
          <EmptyState
            icon={<Building2 />}
            title={q ? `Keine Kunden für „${q}“` : "Noch keine Kunden angelegt"}
            hint={q ? "Suchbegriff ändern oder inaktive Kunden einblenden." : "Legen Sie den ersten Kunden an, um Tickets erfassen zu können."}
            action={canWrite && !q ? <Button variant="primary" onClick={() => setCreateOpen(true)}><Plus /> Neuer Kunde</Button> : undefined}
          />
        ) : null}
      </div>
      <OrganizationDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={(id) => router.push(`/customers/${id}`)} />
    </div>
  );
}

/**
 * Logo direkt aus der Kundenliste hochladen oder ersetzen – ohne das Kundenpanel zu öffnen. Dieselbe Prüfung wie auf der
 * Kundenseite (Format und Größe) läuft auf dem Server.
 */
function ListLogoButton({ organizationId, organizationName }: { organizationId: string; organizationName: string }) {
  const qc = useQueryClient();
  const input = React.useRef<HTMLInputElement>(null);
  const upload = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.set("file", file);
      return apiFetch(`/api/v1/organizations/${organizationId}/logo`, { method: "POST", body: form });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["organizations"] });
      void qc.invalidateQueries({ queryKey: ["organization", organizationId] });
      toast.success(`Logo für ${organizationName} gespeichert.`);
    },
    onError: showError,
  });
  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          input.current?.click();
        }}
        disabled={upload.isPending}
        aria-label={`Logo für ${organizationName} hochladen`}
        title="Logo hochladen oder ersetzen"
        className="ml-1 inline-flex size-6 items-center justify-center rounded text-ink-3 hover:bg-surface-2 hover:text-ink disabled:opacity-50"
      >
        <ImageUp className="size-3.5" />
      </button>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp,image/x-icon,.ico"
        className="hidden"
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) upload.mutate(file);
        }}
      />
    </>
  );
}
