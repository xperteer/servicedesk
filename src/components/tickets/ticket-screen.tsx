"use client";

import { BookPlus, CopyPlus, GitMerge, Link2, MoreHorizontal, PanelRight, RotateCcw, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { toast } from "sonner";
import { BillingBadge, SlaBadge } from "@/components/common/badges";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { EmptyState, Skeleton } from "@/components/ui/misc";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/overlays";
import { ApiError } from "@/lib/client/api";
import { useHotkeys } from "@/lib/client/hotkeys";
import { useKnowledgeDraft } from "@/lib/client/ai";
import { useTicketMail } from "@/lib/client/mail";
import { useCan, useMeta, useTicket, useTimeline, useUpdateTicket, type TicketDto } from "@/lib/client/queries";
import { useWorkspace } from "@/lib/client/store";
import { useDeleteTicket, usePurgeTicket, useRestoreTicket } from "@/lib/client/trash";
import { formatDate, formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { AnalysisPanel, SimilarPanel } from "./ai-panel";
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
  // Geschlossen oder im Papierkorb: Der Betreff ist nicht mehr änderbar.
  const closed = ticket.status === "CLOSED" || ticket.deletedAt !== null;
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

/** Hinweis an einem Ticket im Papierkorb – mit Wiederherstellen und (für Administratoren) Endgültig löschen. */
function TrashBanner({ ticket }: { ticket: TicketDto }) {
  const router = useRouter();
  const confirm = useConfirm();
  const canRestore = useCan("ticket.delete");
  const canPurge = useCan("ticket.purge");
  const restore = useRestoreTicket();
  const purge = usePurgeTicket();
  const closeTab = useWorkspace((s) => s.closeTab);
  if (!ticket.deletedAt || !ticket.purgeAt) return null;
  return (
    <div role="region" aria-label="Papierkorb" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-danger/30 bg-danger-soft px-4 py-2 text-[13px]">
      <Trash2 className="size-4 shrink-0 text-danger" aria-hidden />
      <p className="min-w-0 flex-1">
        <span className="font-semibold text-danger">Im Papierkorb – wird am {formatDate(ticket.purgeAt)} endgültig gelöscht.</span>{" "}
        <span className="text-ink-2">
          Gelöscht am {formatDateTime(ticket.deletedAt)}
          {ticket.deletedBy ? ` von ${ticket.deletedBy.name}` : ""}. Bis dahin ist das Ticket schreibgeschützt.
        </span>
      </p>
      <div className="flex gap-1.5">
        {canRestore ? (
          <Button size="sm" variant="primary" disabled={restore.isPending} onClick={() => restore.mutate(ticket.id)}>
            <RotateCcw /> Wiederherstellen
          </Button>
        ) : null}
        {canPurge ? (
          <Button
            size="sm"
            variant="danger"
            disabled={purge.isPending}
            onClick={async () => {
              const ok = await confirm({
                title: `Ticket #${ticket.number} endgültig löschen?`,
                description: "Nachrichten, Anhänge und Verknüpfungen werden sofort und unwiderruflich gelöscht. Das Audit-Log bleibt erhalten.",
                confirmLabel: "Endgültig löschen",
                danger: true,
              });
              if (!ok) return;
              purge.mutate(ticket.id, {
                onSuccess: () => {
                  closeTab(ticket.number);
                  router.push("/tickets?trash=1");
                },
              });
            }}
          >
            <Trash2 /> Endgültig löschen
          </Button>
        ) : null}
      </div>
    </div>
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
  const confirm = useConfirm();
  const canDelete = useCan("ticket.delete");
  const remove = useDeleteTicket();
  const restore = useRestoreTicket();
  const lastListUrl = useWorkspace((s) => s.lastListUrl);
  const canWriteKnowledge = useCan("knowledge.write");
  const knowledgeDraft = useKnowledgeDraft(number);

  const data = ticket.data;
  React.useEffect(() => {
    // Tickets im Papierkorb bekommen keinen Tab (und verlieren ihn beim Löschen).
    if (data && !data.deletedAt) openTab({ number: data.number, subject: data.subject });
    if (data?.deletedAt) closeTab(data.number);
  }, [data, openTab, closeTab]);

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
    // Im Papierkorb ist das Ticket schreibgeschützt – keine Tastaturkürzel für Änderungen.
    Boolean(data) && !data?.deletedAt,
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
  const deleted = data.deletedAt !== null;
  const moveToTrash = async () => {
    const days = meta.data?.trashRetentionDays ?? 30;
    const ok = await confirm({
      title: `Ticket #${data.number} löschen?`,
      description: `Das Ticket kommt in den Papierkorb und wird nach ${days} Tagen endgültig gelöscht. Bis dahin lässt es sich wiederherstellen.`,
      confirmLabel: "In den Papierkorb",
      danger: true,
    });
    if (!ok) return;
    remove.mutate(data.id, {
      onSuccess: () => {
        closeTab(data.number);
        toast.success(`Ticket #${data.number} in den Papierkorb verschoben`, { action: { label: "Rückgängig", onClick: () => restore.mutate(data.id) } });
        router.push(lastListUrl);
      },
    });
  };

  return (
    <div className="flex h-full flex-col">
      {/* Kopfzeile des Tickets */}
      {/* Auf dem Smartphone zweizeilig: oben Nummer und Betreff in voller Breite, darunter Zustand und Aktionen. */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-surface px-3 py-2 max-sm:items-start">
        <span className="tnum shrink-0 pl-1 text-ink-3 max-sm:pt-px">#{data.number}</span>
        <SubjectField key={data.subject} ticket={data} />
        <div className="flex shrink-0 items-center gap-1.5 max-sm:w-full max-sm:pl-1">
          {deleted ? null : <SlaBadge sla={data.sla} />}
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
              {!deleted ? (
                <>
                  <DropdownMenuItem onSelect={() => setLinkOpen(true)}>
                    <Link2 /> Mit Ticket verknüpfen
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled={closed} onSelect={() => setMergeOpen(true)}>
                    <GitMerge /> In anderes Ticket zusammenführen
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => router.push(`/tickets/new?followUpOf=${data.number}`)}>
                    <CopyPlus /> Folgeticket anlegen
                  </DropdownMenuItem>
                  {canWriteKnowledge && meta.data?.ai.llm ? (
                    <DropdownMenuItem
                      disabled={knowledgeDraft.isPending}
                      onSelect={() => {
                        const pending = toast.loading("Die KI schreibt einen Entwurf …");
                        knowledgeDraft.mutate(undefined, {
                          onSuccess: (article) => {
                            toast.success("Entwurf angelegt – bitte prüfen, ergänzen und freigeben", { id: pending });
                            router.push(`/knowledge/${article.number}`);
                          },
                          onError: (err) => toast.error(err.message, { id: pending }),
                        });
                      }}
                    >
                      <BookPlus /> Wissensartikel-Entwurf mit KI
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuSeparator />
                </>
              ) : null}
              <DropdownMenuItem
                onSelect={() => {
                  void navigator.clipboard.writeText(`${window.location.origin}/tickets/${data.number}`);
                  toast.success("Link kopiert");
                }}
              >
                Link kopieren
              </DropdownMenuItem>
              {canDelete && !deleted ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => void moveToTrash()} className="text-danger focus:text-danger">
                    <Trash2 /> Löschen
                  </DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <TrashBanner ticket={data} />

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
            <Timeline timeline={timeline.data} loading={timeline.isLoading} ticketNumber={data.number} readOnly={deleted} />
            {deleted ? null : <Composer ref={composerRef} ticket={data} />}
          </section>
        </div>

        {/* Rechts: KI-Analyse, Zeit, Kunde, ähnliche Tickets und Wissen */}
        <aside
          className={cn(
            "scroll-thin w-[21rem] shrink-0 overflow-y-auto border-l border-line bg-surface max-xl:absolute max-xl:inset-y-0 max-xl:right-0 max-xl:z-20 max-xl:shadow-pop max-md:w-full",
            contextOpen ? "max-xl:block" : "max-xl:hidden",
          )}
          aria-label="Zeiterfassung und Kunde"
        >
          <AnalysisPanel ticket={data} onInsertQuestions={(html) => composerRef.current?.insertDraft(html)} />
          {deleted ? null : <TimePanel ref={timeRef} ticket={data} />}
          <CustomerPanel ticket={data} />
          {deleted ? null : <SimilarPanel ticket={data} />}
        </aside>
      </div>

      <LinkDialog ticket={data} open={linkOpen} onOpenChange={setLinkOpen} />
      <MergeDialog ticket={data} open={mergeOpen} onOpenChange={setMergeOpen} />
    </div>
  );
}
