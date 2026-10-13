"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import * as React from "react";
import { toast } from "sonner";
import { StatusBadge } from "@/components/common/badges";
import { Button } from "@/components/ui/button";
import { Input, Label, NativeSelect } from "@/components/ui/input";
import { ErrorNote, Spinner } from "@/components/ui/misc";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/overlays";
import type { LinkType } from "@/generated/prisma/enums";
import { apiFetch } from "@/lib/client/api";
import { invalidateTicket, useTickets, type TicketDto, type TicketListItemDto } from "@/lib/client/queries";
import { LINK_LABEL } from "@/lib/labels";
import { cn } from "@/lib/utils";

/** Ticketsuche mit Auswahl – nach Nummer, Betreff oder Inhalt. */
export function TicketSearch({ exclude, organizationId, selected, onSelect }: { exclude?: string; organizationId?: string; selected: TicketListItemDto | null; onSelect: (t: TicketListItemDto | null) => void }) {
  const [text, setText] = React.useState("");
  const [query, setQuery] = React.useState("");
  React.useEffect(() => {
    const t = setTimeout(() => setQuery(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const results = useTickets({ filter: { q: query || undefined, ...(organizationId ? { organizationId: [organizationId] } : {}) }, sort: "updatedAt", dir: "desc", page: 1, pageSize: 8 });
  const items = results.data?.items.filter((t) => t.id !== exclude) ?? [];
  return (
    <div>
      <Label htmlFor="ticket-search">Ticket</Label>
      <div className="relative">
        <Input id="ticket-search" value={text} onChange={(e) => { setText(e.target.value); onSelect(null); }} placeholder="Nummer, Betreff oder Stichwort" autoFocus autoComplete="off" />
        {results.isFetching ? <Spinner className="absolute top-2 right-2" /> : null}
      </div>
      <ul className="scroll-thin mt-2 max-h-56 overflow-y-auto rounded-md border border-line" role="listbox" aria-label="Gefundene Tickets">
        {items.length === 0 ? <li className="px-3 py-4 text-center text-ink-3">{results.isLoading ? "Suche …" : "Keine passenden Tickets."}</li> : null}
        {items.map((t) => (
          <li key={t.id} role="option" aria-selected={selected?.id === t.id}>
            <button type="button" onClick={() => onSelect(t)} className={cn("flex w-full items-center gap-2 border-b border-line px-2.5 py-1.5 text-left last:border-b-0 hover:bg-surface-2", selected?.id === t.id && "bg-accent-soft hover:bg-accent-soft")}>
              <span className="tnum w-11 shrink-0 text-[12px] text-ink-3">#{t.number}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate">{t.subject}</span>
                <span className="block truncate text-[11px] text-ink-3">{t.organization.name}</span>
              </span>
              <StatusBadge status={t.status} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

const LINK_TYPES: LinkType[] = ["RELATES_TO", "DUPLICATE_OF", "BLOCKS", "CAUSED_BY", "FOLLOW_UP_OF"];

function LinkForm({ ticket, onClose }: { ticket: TicketDto; onClose: () => void }) {
  const qc = useQueryClient();
  const [target, setTarget] = React.useState<TicketListItemDto | null>(null);
  const [type, setType] = React.useState<LinkType>("RELATES_TO");
  const link = useMutation({
    mutationFn: () => apiFetch(`/api/v1/tickets/${ticket.number}/links`, { method: "POST", body: { targetTicketId: target!.id, type } }),
    onSuccess: () => {
      invalidateTicket(qc, ticket.number);
      toast.success("Tickets verknüpft");
      onClose();
    },
  });
  return (
    <>
      <div className="space-y-3">
        <div>
          <Label htmlFor="link-type">Beziehung</Label>
          <NativeSelect id="link-type" value={type} onChange={(e) => setType(e.target.value as LinkType)}>
            {LINK_TYPES.map((t) => (
              <option key={t} value={t}>
                Dieses Ticket: {LINK_LABEL[t]} …
              </option>
            ))}
          </NativeSelect>
        </div>
        <TicketSearch exclude={ticket.id} selected={target} onSelect={setTarget} />
        <ErrorNote error={link.error} />
      </div>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Abbrechen
        </Button>
        <Button variant="primary" disabled={!target || link.isPending} onClick={() => link.mutate()}>
          Verknüpfen
        </Button>
      </DialogFooter>
    </>
  );
}

/** Der Dialoginhalt wird bei jedem Öffnen neu aufgebaut – Auswahl und Suchtext starten daher leer. */
export function LinkDialog({ ticket, open, onOpenChange }: { ticket: TicketDto; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={`Ticket #${ticket.number} verknüpfen`}>
        <LinkForm ticket={ticket} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function MergeForm({ ticket, onClose }: { ticket: TicketDto; onClose: () => void }) {
  const qc = useQueryClient();
  const router = useRouter();
  const [target, setTarget] = React.useState<TicketListItemDto | null>(null);
  const merge = useMutation({
    mutationFn: () => apiFetch<{ targetNumber: number }>(`/api/v1/tickets/${ticket.number}/merge`, { method: "POST", body: { targetTicketId: target!.id } }),
    onSuccess: (result) => {
      invalidateTicket(qc);
      toast.success(`In Ticket #${result.targetNumber} zusammengeführt`);
      onClose();
      router.push(`/tickets/${result.targetNumber}`);
    },
  });
  return (
    <>
      <div className="space-y-3">
        <TicketSearch exclude={ticket.id} organizationId={ticket.organization.id} selected={target} onSelect={setTarget} />
        <p className="text-[12px] text-ink-3">Zur Auswahl stehen nur Tickets von {ticket.organization.name}.</p>
        <ErrorNote error={merge.error} />
      </div>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Abbrechen
        </Button>
        <Button variant="primary" disabled={!target || target.status === "CLOSED" || merge.isPending} onClick={() => merge.mutate()}>
          {target ? `In #${target.number} zusammenführen` : "Zusammenführen"}
        </Button>
      </DialogFooter>
    </>
  );
}

export function MergeDialog({ ticket, open, onOpenChange }: { ticket: TicketDto; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={`Ticket #${ticket.number} zusammenführen`}
        description="Nachrichten, Anhänge und Zeitbuchungen wandern in das Zielticket. Dieses Ticket wird geschlossen. Das lässt sich nicht rückgängig machen."
      >
        <MergeForm ticket={ticket} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
