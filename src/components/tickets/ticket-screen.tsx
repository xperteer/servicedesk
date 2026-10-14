"use client";

import { CopyPlus, GitMerge, Link2, MoreHorizontal, PanelRight } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { toast } from "sonner";
import { BillingBadge, SlaBadge } from "@/components/common/badges";
import { Button } from "@/components/ui/button";
import { EmptyState, Skeleton } from "@/components/ui/misc";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/overlays";
import { ApiError } from "@/lib/client/api";
import { useHotkeys } from "@/lib/client/hotkeys";
import { useTicketMail } from "@/lib/client/mail";
import { useMeta, useTicket, useTimeline, useUpdateTicket, type TicketDto } from "@/lib/client/queries";
import { useWorkspace } from "@/lib/client/store";
import { cn } from "@/lib/utils";
import { Composer, Timeline, type ComposerHandle } from "./conversation";
import { CustomerPanel } from "./customer-panel";
import { LinkDialog, MergeDialog } from "./ticket-dialogs";
import { TicketProperties } from "./ticket-properties";
import { TimePanel, type TimePanelHandle } from "./time-panel";

/** Betreff – per Klick direkt bearbeitbar. */
function SubjectField({ ticket }: { ticket: TicketDto }) {
  const update = useUpdateTicket(ticket.number);
  const [editing, setEditing] = React.useState(false);
  const [value, setValue] = React.useState(ticket.subject);
  const closed = ticket.status === "CLOSED";
  const commit = () => {
    setEditing(false);
    const next = value.trim();
    if (next.length >= 3 && next !== ticket.subject) update.mutate({ subject: next });
    else setValue(ticket.subject);
  };
  if (editing) {
    return (
      <input
        autoFocus
        aria-label="Betreff"
        value={value}
        maxLength={250}
        onChange={(e) => setValue(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") {
            setValue(ticket.subject);
            setEditing(false);
          }
        }}
        className="h-7 min-w-0 flex-1 rounded-md border border-accent bg-surface px-1.5 text-[15px] font-semibold outline-none ring-2 ring-accent/25"
      />
    );
  }
  return (
    <h1 className="min-w-0 flex-1 text-[15px] font-semibold">
      <button type="button" disabled={closed} onClick={() => setEditing(true)} title={closed ? ticket.subject : "Betreff bearbeiten"} className="block max-w-full rounded-md px-1.5 py-0.5 text-left hover:bg-surface-2 disabled:hover:bg-transparent">
        {/* Breite Bildschirme: eine Zeile; Smartphone: bis zu zwei Zeilen, damit der Betreff lesbar bleibt. */}
        <span className="block truncate max-sm:line-clamp-2 max-sm:whitespace-normal">{ticket.subject}</span>
      </button>
    </h1>
  );
}

/** Dreispaltige Ticketansicht: Eigenschaften, Verlauf mit Editor, Kontext (Zeit und Kunde). */
export function TicketScreen({ number }: { number: number }) {
  const router = useRouter();
  const ticket = useTicket(number);
  const timeline = useTimeline(number);
  // Versandangaben des Antwort-Editors parallel zum Ticket laden: Der Editor weiß dann sofort, ob eine E-Mail hinausgeht.
  useTicketMail(number);
  const meta = useMeta();
  const update = useUpdateTicket(number);
  const openTab = useWorkspace((s) => s.openTab);
  const closeTab = useWorkspace((s) => s.closeTab);
  const composerRef = React.useRef<ComposerHandle>(null);
  const timeRef = React.useRef<TimePanelHandle>(null);
  const [linkOpen, setLinkOpen] = React.useState(false);
  const [mergeOpen, setMergeOpen] = React.useState(false);
  const [contextOpen, setContextOpen] = React.useState(false);

  const data = ticket.data;
  React.useEffect(() => {
    if (data) openTab({ number: data.number, subject: data.subject });
  }, [data, openTab]);

  const notFound = ticket.error instanceof ApiError && ticket.error.status === 404;
  React.useEffect(() => {
    if (notFound) closeTab(number);
  }, [notFound, closeTab, number]);

  useHotkeys(
    {
      r: () => composerRef.current?.focus("PUBLIC_REPLY"),
      i: () => composerRef.current?.focus("INTERNAL_NOTE"),
      a: () => data && data.status !== "CLOSED" && meta.data && data.assignee?.id !== meta.data.me.id && update.mutate({ assigneeId: meta.data.me.id }),
      t: () => timeRef.current?.toggleTimer(),
    },
    Boolean(data),
  );

  if (notFound) {
    return (
      <EmptyState
        title={`Ticket #${number} wurde nicht gefunden`}
        hint="Es existiert nicht oder gehört zu einem Kunden, auf den Sie keinen Zugriff haben."
        action={
          <Button variant="primary" onClick={() => router.push("/tickets")}>
            Zur Ticketliste
          </Button>
        }
      />
    );
  }
  if (ticket.error) return <EmptyState title="Das Ticket konnte nicht geladen werden" hint={ticket.error.message} action={<Button onClick={() => ticket.refetch()}>Erneut versuchen</Button>} />;
  if (!data) {
    return (
      <div className="space-y-3 p-5">
        <Skeleton className="h-7 w-1/2" />
        <Skeleton className="h-40" />
        <Skeleton className="h-24" />
      </div>
    );
  }

  const closed = data.status === "CLOSED";

  return (
    <div className="flex h-full flex-col">
      {/* Kopfzeile des Tickets */}
      {/* Auf dem Smartphone zweizeilig: oben Nummer und Betreff in voller Breite, darunter Zustand und Aktionen. */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-surface px-3 py-2 max-sm:items-start">
        <span className="tnum shrink-0 pl-1 text-ink-3 max-sm:pt-px">#{data.number}</span>
        <SubjectField key={data.subject} ticket={data} />
        <div className="flex shrink-0 items-center gap-1.5 max-sm:w-full max-sm:pl-1">
          <SlaBadge sla={data.sla} />
          {data.billingStatus !== "NO_TIME" ? (
            <span className="hidden items-center gap-1 text-[12px] text-ink-3 sm:flex">
              Abrechnung <BillingBadge status={data.billingStatus} />
            </span>
          ) : null}
          <Button variant="ghost" size="icon-sm" className="max-sm:ml-auto xl:hidden" onClick={() => setContextOpen((o) => !o)} aria-label="Zeit und Kunde ein- oder ausblenden" aria-pressed={contextOpen}>
            <PanelRight />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label="Weitere Aktionen">
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => setLinkOpen(true)}>
                <Link2 /> Mit Ticket verknüpfen
              </DropdownMenuItem>
              <DropdownMenuItem disabled={closed} onSelect={() => setMergeOpen(true)}>
                <GitMerge /> In anderes Ticket zusammenführen
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => router.push(`/tickets/new?followUpOf=${data.number}`)}>
                <CopyPlus /> Folgeticket anlegen
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => {
                  void navigator.clipboard.writeText(`${window.location.origin}/tickets/${data.number}`);
                  toast.success("Link kopiert");
                }}
              >
                Link kopieren
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {data.mergedInto ? (
        <div className="border-b border-line bg-surface-2 px-4 py-1.5 text-[12px] text-ink-2">
          Dieses Ticket wurde in{" "}
          <Link href={`/tickets/${data.mergedInto.number}`} className="font-medium text-accent hover:underline">
            #{data.mergedInto.number} {data.mergedInto.subject}
          </Link>{" "}
          zusammengeführt.
        </div>
      ) : null}

      {/* Der äußere Rahmen ist Bezug für die ausklappbare rechte Spalte – unabhängig von der Höhe der Kopfzeile. */}
      <div className="relative flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 max-md:flex-col max-md:overflow-y-auto">
          {/* Links: Eigenschaften. Auf schmalen Bildschirmen stehen sie unter der Unterhaltung – dort zählt zuerst Lesen und Antworten. */}
          <aside className="scroll-thin w-[19rem] shrink-0 border-r border-line bg-surface md:overflow-y-auto max-md:order-2 max-md:w-full max-md:border-t max-md:border-r-0" aria-label="Ticketeigenschaften">
            <TicketProperties ticket={data} onLink={() => setLinkOpen(true)} />
          </aside>

          {/* Mitte: Verlauf und Editor */}
          <section className="flex min-w-0 flex-1 flex-col max-md:h-[76dvh] max-md:flex-none" aria-label="Unterhaltung">
            <Timeline timeline={timeline.data} loading={timeline.isLoading} ticketNumber={data.number} />
            <Composer ref={composerRef} ticket={data} />
          </section>
        </div>

        {/* Rechts: Zeit und Kunde */}
        <aside
          className={cn(
            "scroll-thin w-[21rem] shrink-0 overflow-y-auto border-l border-line bg-surface max-xl:absolute max-xl:inset-y-0 max-xl:right-0 max-xl:z-20 max-xl:shadow-pop max-md:w-full",
            contextOpen ? "max-xl:block" : "max-xl:hidden",
          )}
          aria-label="Zeiterfassung und Kunde"
        >
          <TimePanel ref={timeRef} ticket={data} />
          <CustomerPanel ticket={data} />
        </aside>
      </div>

      <LinkDialog ticket={data} open={linkOpen} onOpenChange={setLinkOpen} />
      <MergeDialog ticket={data} open={mergeOpen} onOpenChange={setMergeOpen} />
    </div>
  );
}
