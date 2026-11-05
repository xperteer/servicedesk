"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Activity, BookPlus, CopyPlus, Eye, EyeOff, GitMerge, Link2, MoreHorizontal, PanelRight, RotateCcw, SlidersHorizontal, Trash2, Zap } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { toast } from "sonner";
import { BillingBadge, SatisfactionBadge, SlaBadge } from "@/components/common/badges";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { EmptyState, Skeleton } from "@/components/ui/misc";
import { Dialog, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, SheetContent } from "@/components/ui/overlays";
import { ApiError } from "@/lib/client/api";
import { useHotkeys } from "@/lib/client/hotkeys";
import { useKnowledgeDraft } from "@/lib/client/ai";
import { MACRO_EVENT, useApplyMacro, type MacroApplyDto, type MacroEventDetail } from "@/lib/client/automation";
import { useTicketMail } from "@/lib/client/mail";
import { invalidateTicket, useCan, useMeta, useTicket, useTimeline, useUpdateTicket, type TicketDto } from "@/lib/client/queries";
import { useWorkspace } from "@/lib/client/store";
import { useDeleteTicket, usePurgeTicket, useRestoreTicket } from "@/lib/client/trash";
import { BELOW_LG_MEDIA_QUERY, PHONE_MEDIA_QUERY, useMediaQuery } from "@/lib/client/viewport";
import { formatDate, formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { AnalysisPanel, SimilarPanel, useAnalysisHidden } from "./ai-panel";
import { Composer, Timeline, type ComposerHandle } from "./conversation";
import { RemotePanel } from "./remote-panel";
import { SidebarResizer, useSidebarWidth } from "./sidebar-state";
import { PresenceBar, useTicketPresence, type TypingKind } from "./presence";
import { CustomerPanel } from "./customer-panel";
import { MacroPicker } from "./macro-picker";
import { LinkDialog, MergeDialog } from "./ticket-dialogs";
import { TicketProperties } from "./ticket-properties";
import { TimePanel, type TimePanelHandle } from "./time-panel";
import { useWorkQueueNavigation, WorkQueueBar } from "./work-queue";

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
/** Hinweis „aus Monitoring“: Das Ticket entstand aus einem Ausfall einer Prüfung bzw. eines Agenten. */
function MonitoringBanner({ ticket }: { ticket: TicketDto }) {
  const m = ticket.monitoring;
  if (!m) return null;
  const what = m.kind === "AGENT_OFFLINE" ? `Agent „${m.title}“ offline` : `Prüfung „${m.title}“ gestört`;
  return (
    <div role="region" aria-label="Aus Monitoring" className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-surface-2 px-4 py-1.5 text-[12px] text-ink-2">
      <Activity className="size-3.5 shrink-0 text-accent" aria-hidden />
      <span className="font-medium text-ink">Aus Monitoring:</span>
      <span>
        {what} seit {formatDateTime(m.startedAt)}
        {m.endedAt ? ` – wieder in Ordnung seit ${formatDateTime(m.endedAt)}` : " – dauert an"}.
      </span>
      {m.checkId ? (
        <Link href={`/monitoring?check=${encodeURIComponent(m.checkId)}`} className="font-medium text-accent hover:underline">
          Zur Prüfung
        </Link>
      ) : (
        <Link href="/monitoring" className="font-medium text-accent hover:underline">
          Zum Monitoring
        </Link>
      )}
    </div>
  );
}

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

const DETAIL_SECTIONS = [
  { id: "details-properties", label: "Eigenschaften" },
  { id: "details-ai", label: "KI" },
  { id: "details-time", label: "Zeit" },
  { id: "details-remote", label: "Fernwartung" },
  { id: "details-customer", label: "Kunde" },
  { id: "details-similar", label: "Ähnliche" },
] as const;

/**
 * Smartphone und Tablet: Eigenschaften, KI-Analyse, Zeit, Kunde und ähnliche Tickets in einem Blatt („Details“) –
 * der Verlauf behält die volle Breite. Oben Sprungmarken zu den Abschnitten (nur zu denen, die angezeigt werden).
 */
function DetailsSheet({ side, children }: { side: "bottom" | "right"; children: React.ReactNode }) {
  // Der Inhalt existiert erst, wenn das Blatt offen ist (Portal) – daher ein Ref als Zustand.
  const [body, setBody] = React.useState<HTMLDivElement | null>(null);
  const [present, setPresent] = React.useState<string[]>([]);
  React.useEffect(() => {
    if (!body) return;
    // Abschnitte erscheinen teils erst nach dem Laden (KI-Analyse, ähnliche Tickets).
    const update = () => setPresent(DETAIL_SECTIONS.filter((x) => body.querySelector(`#${x.id} > *`)).map((x) => x.id));
    update();
    const observer = new MutationObserver(update);
    observer.observe(body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [body]);
  const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ block: "start", behavior: "smooth" });
  return (
    <SheetContent
      title="Details"
      side={side}
      className={side === "bottom" ? "h-[calc(var(--app-height,100dvh)-2.5rem)]" : undefined}
      headerExtra={
        <nav aria-label="Abschnitte" className="scroll-x-touch flex gap-1.5 px-4 pb-2">
          {DETAIL_SECTIONS.filter((x) => present.includes(x.id)).map((x) => (
            <button key={x.id} type="button" onClick={() => jump(x.id)} className="h-8 shrink-0 rounded-full border border-line px-3 text-[13px] text-ink-2 hover:bg-surface-2">
              {x.label}
            </button>
          ))}
        </nav>
      }
    >
      <div ref={setBody}>{children}</div>
    </SheetContent>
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
  const [analysisHidden, setAnalysisHidden] = useAnalysisHidden();
  const update = useUpdateTicket(number);
  const openTab = useWorkspace((s) => s.openTab);
  const closeTab = useWorkspace((s) => s.closeTab);
  const composerRef = React.useRef<ComposerHandle>(null);
  // Anwesenheit (Kollisionserkennung): wer das Ticket außerdem geöffnet hat bzw. gerade schreibt – nur Information.
  const [typing, setTyping] = React.useState<TypingKind>(null);
  const presence = useTicketPresence(number, typing, Boolean(ticket.data && !ticket.data.deletedAt));
  // Live: Ändert sich der Stand des Tickets (neue Nachricht, geänderte Felder), Ticket und Verlauf neu laden –
  // dieselbe Abfrage wie die Anwesenheit (alle 10 s), ohne Neuladen der Seite.
  const liveQc = useQueryClient();
  const lastStamp = React.useRef<string | null>(null);
  const stamp = presence?.stamp ?? null;
  React.useEffect(() => {
    if (!stamp) return;
    if (lastStamp.current !== null && lastStamp.current !== stamp) invalidateTicket(liveQc, number);
    lastStamp.current = stamp;
  }, [stamp, number, liveQc]);
  const timeRef = React.useRef<TimePanelHandle>(null);
  const [linkOpen, setLinkOpen] = React.useState(false);
  const [mergeOpen, setMergeOpen] = React.useState(false);
  const [contextOpen, setContextOpen] = React.useState(false);
  const [sidebarWidth, setSidebarWidth] = useSidebarWidth();
  const [leftWidth, setLeftWidth] = useSidebarWidth("left");
  const confirm = useConfirm();
  const canDelete = useCan("ticket.delete");
  const remove = useDeleteTicket();
  const restore = useRestoreTicket();
  const lastListUrl = useWorkspace((s) => s.lastListUrl);
  const canWriteKnowledge = useCan("knowledge.write");
  const knowledgeDraft = useKnowledgeDraft(number);
  // Unter 1024 px: Eigenschaften und Kontext im Blatt „Details“ statt in Seitenspalten.
  const compact = useMediaQuery(BELOW_LG_MEDIA_QUERY);
  const phone = useMediaQuery(PHONE_MEDIA_QUERY);
  const [detailsOpen, setDetailsOpen] = React.useState(false);
  const [macroOpen, setMacroOpen] = React.useState(false);
  const applyMacro = useApplyMacro(number);
  const queueNav = useWorkQueueNavigation(number);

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

  /** Makro anwenden: Felder sind danach gespeichert; ein Text kommt als Entwurf in den Editor. „Rückgängig“ im Hinweis. */
  const runMacro = React.useCallback(
    (macroId: string) => {
      applyMacro.mutate(macroId, {
        onSuccess: (result: MacroApplyDto) => {
          if (result.draft) {
            setDetailsOpen(false);
            composerRef.current?.insertDraft(result.draft.html, result.draft.kind);
          }
          const parts = [...result.summary, ...(result.draft ? [result.draft.kind === "PUBLIC_REPLY" ? "Antwort als Entwurf eingefügt – bitte prüfen und selbst senden" : "Notiz als Entwurf eingefügt"] : [])];
          toast.success(`Makro „${result.macro.name}“ angewendet`, {
            description: [parts.join(" · ") || "Keine Änderung nötig", result.undo && !result.undoComplete ? "„Neu“ lässt sich nicht wiederherstellen." : ""].filter(Boolean).join(" "),
            duration: 10_000,
            action: result.undo ? { label: "Rückgängig", onClick: () => update.mutate(result.undo!, { onSuccess: () => toast.success("Änderungen des Makros zurückgenommen") }) } : undefined,
          });
        },
      });
    },
    [applyMacro, update],
  );

  // Befehlspalette: „Makro anwenden …“ bzw. ein bestimmtes Makro für dieses Ticket.
  React.useEffect(() => {
    const onMacro = (e: Event) => {
      const detail = (e as CustomEvent<MacroEventDetail>).detail;
      if (detail.ticketNumber !== number) return;
      if (detail.macroId) runMacro(detail.macroId);
      else setMacroOpen(true);
    };
    window.addEventListener(MACRO_EVENT, onMacro);
    return () => window.removeEventListener(MACRO_EVENT, onMacro);
  }, [number, runMacro]);

  useHotkeys(
    {
      m: () => data && data.status !== "CLOSED" && setMacroOpen(true),
      r: () => composerRef.current?.focus("PUBLIC_REPLY"),
      i: () => composerRef.current?.focus("INTERNAL_NOTE"),
      a: () => data && data.status !== "CLOSED" && meta.data && data.assignee?.id !== meta.data.me.id && update.mutate({ assigneeId: meta.data.me.id }),
      t: () => timeRef.current?.toggleTimer(),
      j: () => queueNav.queue && queueNav.next(),
      k: () => queueNav.queue && queueNav.previous(),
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
          {data.survey?.rating ? <SatisfactionBadge rating={data.survey.rating} /> : null}
          {data.billingStatus !== "NO_TIME" ? (
            <span className="hidden items-center gap-1 text-[12px] text-ink-3 sm:flex">
              Abrechnung <BillingBadge status={data.billingStatus} />
            </span>
          ) : null}
          {!deleted && !closed ? (
            <Button variant="secondary" size="sm" className="max-sm:ml-auto" onClick={() => setMacroOpen(true)} aria-haspopup="dialog" aria-label="Makro anwenden" title="Makro anwenden (M)" disabled={applyMacro.isPending}>
              <Zap /> <span className="max-[380px]:sr-only">Makro</span>
            </Button>
          ) : null}
          {compact ? (
            <Button variant="secondary" size="sm" className={cn(deleted || closed ? "max-sm:ml-auto" : undefined)} onClick={() => setDetailsOpen(true)} aria-haspopup="dialog">
              <SlidersHorizontal /> Details
            </Button>
          ) : (
            <Button variant="ghost" size="icon-sm" className="max-sm:ml-auto xl:hidden" onClick={() => setContextOpen((o) => !o)} aria-label="Zeit und Kunde ein- oder ausblenden" aria-pressed={contextOpen}>
              <PanelRight />
            </Button>
          )}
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
                  {meta.data?.ai.llm ? (
                    <DropdownMenuItem onSelect={() => setAnalysisHidden(!analysisHidden)}>
                      {analysisHidden ? <Eye /> : <EyeOff />} {analysisHidden ? "KI-Analyse einblenden" : "KI-Analyse ausblenden"}
                    </DropdownMenuItem>
                  ) : null}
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

      <WorkQueueBar nav={queueNav} />
      <TrashBanner ticket={data} />
      <MonitoringBanner ticket={data} />

      {data.mergedInto ? (
        <div className="border-b border-line bg-surface-2 px-4 py-1.5 text-[12px] text-ink-2">
          Dieses Ticket wurde in{" "}
          <Link href={`/tickets/${data.mergedInto.number}`} className="font-medium text-accent hover:underline">
            #{data.mergedInto.number} {data.mergedInto.subject}
          </Link>{" "}
          zusammengeführt.
        </div>
      ) : null}

      {compact ? (
        // Smartphone und Tablet: nur Verlauf und Editor; alles Weitere im Blatt „Details“.
        <section className="flex min-h-0 flex-1 flex-col" aria-label="Unterhaltung">
          <Timeline timeline={timeline.data} loading={timeline.isLoading} ticketNumber={data.number} readOnly={deleted} signatureRule={data.organization.signatureRule} staffSignatureAnchor={data.staffSignatureAnchor} onEditScheduled={(draft) => composerRef.current?.loadScheduled(draft)} />
          {deleted ? null : <PresenceBar presence={presence} />}
          {deleted ? null : <Composer ref={composerRef} ticket={data} onMacro={() => setMacroOpen(true)} onTypingChange={setTyping} onSent={queueNav.afterSent} />}
        </section>
      ) : (
        /* Der äußere Rahmen ist Bezug für die ausklappbare rechte Spalte – unabhängig von der Höhe der Kopfzeile. */
        <div className="relative flex min-h-0 flex-1">
          <div className="flex min-h-0 min-w-0 flex-1">
            {/* Links: Eigenschaften */}
            <aside className="scroll-thin shrink-0 overflow-y-auto border-r border-line bg-surface" style={{ width: leftWidth }} aria-label="Ticketeigenschaften">
              <TicketProperties ticket={data} onLink={() => setLinkOpen(true)} />
            </aside>
            <SidebarResizer side="left" width={leftWidth} onChange={setLeftWidth} />

            {/* Mitte: Verlauf und Editor */}
            <section className="flex min-w-0 flex-1 flex-col" aria-label="Unterhaltung">
              <Timeline timeline={timeline.data} loading={timeline.isLoading} ticketNumber={data.number} readOnly={deleted} signatureRule={data.organization.signatureRule} staffSignatureAnchor={data.staffSignatureAnchor} onEditScheduled={(draft) => composerRef.current?.loadScheduled(draft)} />
              {deleted ? null : <PresenceBar presence={presence} />}
              {deleted ? null : <Composer ref={composerRef} ticket={data} onMacro={() => setMacroOpen(true)} onTypingChange={setTyping} onSent={queueNav.afterSent} />}
            </section>
          </div>

          {/* Breite ziehen (ab xl); darunter liegt die Spalte als Überlagerung über dem Verlauf */}
          <SidebarResizer width={sidebarWidth} onChange={setSidebarWidth} />

          {/* Rechts: KI-Analyse, Zeit, Kunde, ähnliche Tickets und Wissen – jeder Abschnitt lässt sich einklappen */}
          <aside
            style={{ "--sidebar-w": `${sidebarWidth}px` } as React.CSSProperties}
            className={cn(
              "scroll-thin w-[21rem] shrink-0 overflow-y-auto border-l border-line bg-surface xl:w-[var(--sidebar-w)] max-xl:absolute max-xl:inset-y-0 max-xl:right-0 max-xl:z-20 max-xl:shadow-pop",
              contextOpen ? "max-xl:block" : "max-xl:hidden",
            )}
            aria-label="Zeiterfassung und Kunde"
          >
            <AnalysisPanel ticket={data} onInsertQuestions={(html) => composerRef.current?.insertDraft(html)} onCopilot={deleted ? undefined : () => composerRef.current?.openCopilot()} />
            {deleted ? null : <TimePanel ref={timeRef} ticket={data} />}
            {deleted ? null : <RemotePanel ticket={data} onInsertInvitation={(html) => composerRef.current?.insertDraft(html, "PUBLIC_REPLY")} onBookTime={(preset) => timeRef.current?.bookPreset(preset)} />}
            <CustomerPanel ticket={data} />
            {deleted ? null : <SimilarPanel ticket={data} />}
          </aside>
        </div>
      )}

      {compact ? (
        <Dialog open={detailsOpen} onOpenChange={setDetailsOpen}>
          <DetailsSheet side={phone ? "bottom" : "right"}>
            <div id="details-properties" className="scroll-mt-2 border-b border-line">
              <TicketProperties ticket={data} onLink={() => setLinkOpen(true)} />
            </div>
            <div id="details-ai" className="scroll-mt-2">
              <AnalysisPanel
                ticket={data}
                onInsertQuestions={(html) => {
                  setDetailsOpen(false);
                  composerRef.current?.insertDraft(html);
                }}
                onCopilot={
                  deleted
                    ? undefined
                    : () => {
                        setDetailsOpen(false);
                        composerRef.current?.openCopilot();
                      }
                }
              />
            </div>
            <div id="details-time" className="scroll-mt-2">{deleted ? null : <TimePanel ref={timeRef} ticket={data} />}</div>
            <div id="details-remote" className="scroll-mt-2">
              {deleted ? null : (
                <RemotePanel
                  ticket={data}
                  onInsertInvitation={(html) => {
                    setDetailsOpen(false);
                    composerRef.current?.insertDraft(html, "PUBLIC_REPLY");
                  }}
                  onBookTime={(preset) => timeRef.current?.bookPreset(preset)}
                />
              )}
            </div>
            <div id="details-customer" className="scroll-mt-2">
              <CustomerPanel ticket={data} />
            </div>
            <div id="details-similar" className="scroll-mt-2">{deleted ? null : <SimilarPanel ticket={data} />}</div>
          </DetailsSheet>
        </Dialog>
      ) : null}

      {deleted ? null : <MacroPicker open={macroOpen} onOpenChange={setMacroOpen} onPick={(m) => runMacro(m.id)} disabled={closed} />}
      <LinkDialog ticket={data} open={linkOpen} onOpenChange={setLinkOpen} />
      <MergeDialog ticket={data} open={mergeOpen} onOpenChange={setMergeOpen} />
    </div>
  );
}
