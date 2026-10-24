"use client";

import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Inbox, MailWarning, Paperclip, Send } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import * as React from "react";
import { toast } from "sonner";
import { StatusBadge } from "@/components/common/badges";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorNote, Skeleton, Spinner } from "@/components/ui/misc";
import { ApiError } from "@/lib/client/api";
import { useHotkeys } from "@/lib/client/hotkeys";
import {
  mailIsActive,
  useMailInbox,
  useMailMessage,
  useMailOutbox,
  useMailStatus,
  useReprocessMail,
  useRetryMail,
  type MailMessageDto,
  type MailStatusDto,
  type OutboxItemDto,
  type OutboxStatus,
  type ReprocessResultDto,
  type TriageItemDto,
  type TriageStatus,
} from "@/lib/client/mail";
import { useCan } from "@/lib/client/queries";
import { formatDateTime, formatRelative } from "@/lib/format";
import { MAIL_STATUS_LABEL } from "@/lib/labels";
import { summarizeRecipients } from "@/lib/mail-ui";
import { cn } from "@/lib/utils";
import { MailMessageView } from "./mail-message";
import { AssignCustomerDialog, AssignTicketDialog, IgnoreDialog } from "./triage-dialogs";

type TabKey = "unassigned" | "ignored" | "failed" | "outbox";

const TRIAGE_STATUS: Record<Exclude<TabKey, "outbox">, TriageStatus> = { unassigned: "UNASSIGNED", ignored: "IGNORED", failed: "FAILED" };
const OUTBOX_STATUSES: OutboxStatus[] = ["FAILED", "QUEUED", "SENDING", "SENT"];

const EMPTY: Record<Exclude<TabKey, "outbox">, { title: string; hint: string }> = {
  unassigned: {
    title: "Keine E-Mails ohne Zuordnung",
    hint: "Hier stehen E-Mails, deren Absender keinem Kunden zugeordnet werden konnte. Erst wenn Sie eine solche E-Mail einem Kunden oder einem Ticket zuordnen, entsteht daraus ein Ticket.",
  },
  ignored: {
    title: "Nichts aussortiert",
    hint: "Hier stehen automatische Nachrichten (Abwesenheitsnotizen, Newsletter, Zustellberichte) und von Hand aussortierte E-Mails. Irrt die Erkennung, lässt sich eine E-Mail erneut verarbeiten.",
  },
  failed: {
    title: "Keine fehlgeschlagenen E-Mails",
    hint: "Hier stehen E-Mails, die sich nicht verarbeiten ließen – mit dem Grund. Der ServiceDesk versucht es mehrfach von selbst; danach lässt sich die Verarbeitung von Hand wiederholen.",
  },
};

const OUTBOX_EMPTY: Record<OutboxStatus, { title: string; hint: string }> = {
  FAILED: { title: "Keine fehlgeschlagenen E-Mails im Ausgang", hint: "Hier stehen Antworten, deren E-Mail nicht gesendet oder nicht zugestellt werden konnte. Sie lassen sich mit unveränderten Empfängern erneut senden." },
  QUEUED: { title: "Nichts wartet auf den Versand", hint: "Antworten werden in der Regel innerhalb weniger Sekunden gesendet. Nach einem Fehlversuch wartet eine E-Mail hier auf den nächsten automatischen Versuch." },
  SENDING: { title: "Gerade wird nichts gesendet", hint: "E-Mails stehen hier nur für den Augenblick des Sendens – oder solange der Ausgang eines abgebrochenen Versands geklärt wird." },
  SENT: { title: "Noch keine E-Mails gesendet", hint: "Hier stehen die zuletzt gesendeten Antworten." },
};

function tabOfMessage(message: MailMessageDto): TabKey | null {
  if (message.direction === "OUTBOUND") return "outbox";
  if (message.status === "UNASSIGNED") return "unassigned";
  if (message.status === "IGNORED") return "ignored";
  if (message.status === "FAILED") return "failed";
  return null;
}

// ───────────────────────────── Listen ─────────────────────────────

const rowBase = "block w-full border-b border-line px-3.5 py-2.5 text-left hover:bg-surface-2";
const rowSelected = "bg-accent-soft shadow-[inset_2px_0_0_var(--accent)] hover:bg-accent-soft";

function InboxRow({ item, selected, onSelect }: { item: TriageItemDto; selected: boolean; onSelect: () => void }) {
  const ref = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  return (
    <li>
      <button ref={ref} type="button" onClick={onSelect} aria-current={selected ? "true" : undefined} className={cn(rowBase, selected && rowSelected)}>
        <span className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate font-medium">{item.from.name ?? item.from.address}</span>
          {item.hasAttachments ? <Paperclip className="size-3 shrink-0 self-center text-ink-3" aria-label="mit Anhängen" /> : null}
          <time className="shrink-0 text-[12px] text-ink-3" dateTime={item.receivedAt ?? undefined} title={formatDateTime(item.receivedAt)}>
            {formatRelative(item.receivedAt)}
          </time>
        </span>
        {item.from.name ? <span className="block truncate text-[12px] text-ink-3">{item.from.address}</span> : null}
        {item.originalFrom ? <span className="block truncate text-[12px] text-ink-2">Weitergeleitet · ursprünglich von {item.originalFrom.name ?? item.originalFrom.address}</span> : null}
        <span className="mt-0.5 block truncate">{item.subject || "(Kein Betreff)"}</span>
        {item.preview ? <span className="mt-0.5 line-clamp-2 text-[12px] text-ink-2">{item.preview}</span> : null}
        {item.status !== "UNASSIGNED" && item.statusReason ? <span className={cn("mt-1 line-clamp-2 text-[12px]", item.status === "FAILED" ? "text-danger" : "text-ink-3")}>{item.statusReason}</span> : null}
      </button>
    </li>
  );
}

const OUTBOX_PILL: Record<OutboxStatus, string> = { FAILED: "bg-danger-soft text-danger", QUEUED: "bg-surface-2 text-ink-2", SENDING: "bg-accent-soft text-accent", SENT: "bg-ok-soft text-ok" };

function OutboxStatusPill({ status }: { status: OutboxStatus }) {
  return (
    <span role="status" data-mail-status={status} className={cn("inline-flex h-5 shrink-0 items-center rounded px-1.5 text-[11px] font-medium whitespace-nowrap", OUTBOX_PILL[status])}>
      {MAIL_STATUS_LABEL[status]}
    </span>
  );
}

function OutboxRow({ item, selected, onSelect }: { item: OutboxItemDto; selected: boolean; onSelect: () => void }) {
  return (
    <li>
      <button type="button" onClick={onSelect} aria-current={selected ? "true" : undefined} className={cn(rowBase, selected && rowSelected)}>
        <span className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate font-medium">an {summarizeRecipients(item.to)}</span>
          <time className="shrink-0 text-[12px] text-ink-3" dateTime={item.sentAt ?? item.createdAt} title={formatDateTime(item.sentAt ?? item.createdAt)}>
            {formatRelative(item.sentAt ?? item.createdAt)}
          </time>
        </span>
        <span className="mt-0.5 block truncate">{item.subject}</span>
        {item.ticket ? (
          <span className="mt-0.5 block truncate text-[12px] text-ink-3">
            #{item.ticket.number} · {item.ticket.organization.name}
            {item.acknowledgement ? " · Eingangsbestätigung" : ""}
          </span>
        ) : null}
        {item.status === "FAILED" || (item.status === "QUEUED" && item.attempts > 0) ? <span className={cn("mt-1 line-clamp-2 text-[12px]", item.status === "FAILED" ? "text-danger" : "text-ink-3")}>{item.lastError ?? item.statusReason}</span> : null}
      </button>
    </li>
  );
}

function ListFrame({
  loading,
  error,
  empty,
  hasMore,
  loadingMore,
  onMore,
  label,
  children,
}: {
  loading: boolean;
  error: unknown;
  empty: React.ReactNode;
  hasMore: boolean;
  loadingMore: boolean;
  onMore: () => void;
  label: string;
  children: React.ReactNode[];
}) {
  return (
    <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
      <ErrorNote error={error} className="m-3" />
      {loading ? (
        <div className="space-y-3 p-3.5">
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      ) : children.length === 0 && !error ? (
        empty
      ) : (
        <>
          <ul aria-label={label}>{children}</ul>
          {hasMore ? (
            <div className="p-3 text-center">
              <Button size="sm" disabled={loadingMore} onClick={onMore}>
                {loadingMore ? "Wird geladen …" : "Weitere laden"}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

// ───────────────────────────── Detail: Eingang ─────────────────────────────

function reprocessMessage(result: ReprocessResultDto): string {
  switch (result.outcome) {
    case "ticket":
      return `Ticket #${result.ticketNumber} wurde angelegt.`;
    case "reply":
      return `Die E-Mail wurde als Kundennachricht in Ticket #${result.ticketNumber} übernommen.`;
    case "forward_reply":
      return `Die E-Mail wurde als Antwort auf eine Weiterleitung (interne Nachricht) in Ticket #${result.ticketNumber} übernommen.`;
    case "unassigned":
      return "Der Absender ist keinem Kunden zugeordnet – die E-Mail steht jetzt unter „Nicht zugeordnet“.";
    case "bounce":
      return "Die E-Mail wurde als Unzustellbarkeitsbericht einer gesendeten Antwort zugeordnet.";
    case "ignored":
      return `Die E-Mail bleibt aussortiert${result.statusReason ? `: ${result.statusReason}` : "."}`;
  }
}

/** Ergänzt den Schlusspunkt, falls der (vom Server gelieferte) Grund ohne Satzzeichen endet. */
const sentence = (text: string | null | undefined) => (!text ? "" : /[.!?…]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

function Note({ tone = "neutral", children }: { tone?: "neutral" | "danger" | "ok"; children: React.ReactNode }) {
  return (
    <div className={cn("rounded-md border px-3 py-2 text-[12px] wrap-anywhere", tone === "danger" ? "border-danger/30 bg-danger-soft text-danger" : tone === "ok" ? "border-ok/30 bg-ok-soft text-ink" : "border-line bg-surface-2 text-ink-2")}>{children}</div>
  );
}

function DetailFrame({ title, onBack, actions, children }: { title: string; onBack: () => void; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-surface px-3.5 py-2">
        <Button variant="ghost" size="icon-sm" className="lg:hidden" onClick={onBack} aria-label="Zurück zur Liste">
          <ArrowLeft />
        </Button>
        <h2 className="min-w-0 flex-1 truncate text-[14px] font-semibold" title={title}>
          {title}
        </h2>
        {actions ? <div className="flex flex-wrap items-center gap-1.5 max-sm:w-full">{actions}</div> : null}
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto bg-canvas px-4 py-4">
        <div className="mx-auto max-w-3xl space-y-3">{children}</div>
      </div>
    </div>
  );
}

function DetailLoading({ onBack }: { onBack: () => void }) {
  return (
    <DetailFrame title="E-Mail" onBack={onBack}>
      <Skeleton className="h-5 w-2/3" />
      <Skeleton className="h-16" />
      <Skeleton className="h-48" />
    </DetailFrame>
  );
}

function InboundDetail({ message, canTriage, onBack, onGone }: { message: MailMessageDto; canTriage: boolean; onBack: () => void; onGone: () => void }) {
  const canWrite = useCan("ticket.write");
  const reprocess = useReprocessMail();
  const [dialog, setDialog] = React.useState<"customer" | "ticket" | "ignore" | null>(null);
  const [reprocessed, setReprocessed] = React.useState<ReprocessResultDto | null>(null);
  const mayAct = canTriage && canWrite;
  const nextAttempt = message.status === "FAILED" ? message.nextAttemptAt : null;

  const actions =
    mayAct && message.status === "UNASSIGNED" ? (
      <>
        <Button variant="primary" size="sm" onClick={() => setDialog("customer")}>
          Kunde zuordnen
        </Button>
        <Button size="sm" onClick={() => setDialog("ticket")}>
          Bestehendem Ticket zuordnen
        </Button>
        <Button size="sm" onClick={() => setDialog("ignore")}>
          Aussortieren
        </Button>
      </>
    ) : mayAct && (message.status === "IGNORED" || message.status === "FAILED") && !message.ticket ? (
      <Button
        variant="primary"
        size="sm"
        disabled={reprocess.isPending}
        onClick={() => reprocess.mutate(message.id, { onSuccess: setReprocessed })}
        title={message.status === "IGNORED" ? "Die E-Mail wird wie eine gewöhnliche E-Mail behandelt – die Prüfung auf automatische Nachrichten entfällt." : "Die Verarbeitung jetzt wiederholen"}
      >
        {reprocess.isPending ? <Spinner className="size-3.5 text-current" /> : null} Erneut verarbeiten
      </Button>
    ) : null;

  return (
    <DetailFrame title={message.subject || "(Kein Betreff)"} onBack={onBack} actions={actions}>
      {reprocessed ? (
        <Note tone={reprocessed.outcome === "ignored" ? "neutral" : "ok"}>
          <span role="status">{reprocessMessage(reprocessed)}</span>{" "}
          {reprocessed.ticketNumber ? (
            <Link href={`/tickets/${reprocessed.ticketNumber}`} className="font-medium text-accent hover:underline">
              Ticket #{reprocessed.ticketNumber} öffnen
            </Link>
          ) : null}
        </Note>
      ) : message.ticket ? (
        <Note tone="ok">
          Diese E-Mail gehört zu{" "}
          <Link href={`/tickets/${message.ticket.number}`} className="font-medium text-accent hover:underline">
            Ticket #{message.ticket.number} {message.ticket.subject}
          </Link>{" "}
          ({message.ticket.organization.name}).
        </Note>
      ) : message.status === "FAILED" ? (
        <Note tone="danger">
          <p className="font-medium">Diese E-Mail konnte nicht verarbeitet werden.</p>
          <p className="mt-0.5 text-ink-2">{message.statusReason ?? message.lastError ?? "Der Grund ist nicht bekannt."}</p>
          <p className="mt-0.5 text-ink-2">{nextAttempt ? `Nächster automatischer Versuch ${formatRelative(nextAttempt)}.` : "Es folgt kein weiterer automatischer Versuch."}</p>
        </Note>
      ) : message.status === "IGNORED" ? (
        <Note>
          <span className="font-medium text-ink">Aussortiert.</span> {sentence(message.statusReason)} Es ist kein Ticket entstanden. {mayAct ? "Mit „Erneut verarbeiten“ wird die E-Mail wie eine gewöhnliche E-Mail behandelt." : ""}
        </Note>
      ) : (
        <Note>
          <span className="font-medium text-ink">Nicht zugeordnet.</span> {sentence(message.statusReason ?? "Der Absender ist keinem Kunden zugeordnet.")} Es ist noch kein Ticket entstanden.
          {message.suggestions?.organizations.length ? (
            <>
              {" "}
              Möglicherweise passend:{" "}
              {message.suggestions.organizations
                .map((o) => `${o.name}${o.isActive ? "" : " (deaktiviert)"} – ${o.match === "contact" ? `Ansprechpartner ${o.contact?.name ?? ""}${o.contact && !o.contact.isActive ? " (deaktiviert)" : ""}` : `Domain ${message.suggestions!.senderDomain}`}`)
                .join("; ")}
              .
            </>
          ) : null}
        </Note>
      )}
      <ErrorNote error={reprocess.error} />
      <div className="rounded-lg border border-line bg-surface px-4 py-3.5">
        <MailMessageView message={message} showSubject={false} />
      </div>

      {/* Der Inhalt eines Dialogs wird bei jedem Öffnen neu aufgebaut; nach der Zuordnung bleibt er mit dem Ergebnis stehen. */}
      <AssignCustomerDialog message={message} open={dialog === "customer"} onOpenChange={(o) => setDialog(o ? "customer" : null)} />
      <AssignTicketDialog message={message} open={dialog === "ticket"} onOpenChange={(o) => setDialog(o ? "ticket" : null)} />
      <IgnoreDialog
        message={message}
        open={dialog === "ignore"}
        onOpenChange={(o) => setDialog(o ? "ignore" : null)}
        onIgnored={() => {
          setDialog(null);
          toast.success("E-Mail aussortiert");
          onGone();
        }}
      />
    </DetailFrame>
  );
}

// ───────────────────────────── Detail: Ausgang ─────────────────────────────

function OutboundDetail({ message, mailActive, onBack }: { message: MailMessageDto; mailActive: boolean; onBack: () => void }) {
  const canWrite = useCan("ticket.write");
  const retry = useRetryMail(message.ticket?.number);
  const status = message.status as OutboxStatus;
  const actions = (
    <>
      <OutboxStatusPill status={status} />
      {status === "FAILED" && canWrite ? (
        <Button
          variant="primary"
          size="sm"
          disabled={retry.isPending || !mailActive}
          onClick={() => retry.mutate(message.id, { onSuccess: () => toast.success("E-Mail wird erneut gesendet") })}
          title={mailActive ? "Mit unveränderten Empfängern und unverändertem Inhalt erneut senden" : "Erneutes Senden ist erst möglich, wenn die E-Mail-Anbindung wieder aktiv ist."}
        >
          {retry.isPending ? "Wird vorgemerkt …" : "Erneut senden"}
        </Button>
      ) : null}
      {message.ticket ? (
        <Button size="sm" asChildLink href={`/tickets/${message.ticket.number}`}>
          Ticket #{message.ticket.number} öffnen
        </Button>
      ) : null}
    </>
  );
  return (
    <DetailFrame title={message.subject} onBack={onBack} actions={actions}>
      {status === "FAILED" ? (
        <Note tone="danger">
          <p className="font-medium">{message.statusReason?.startsWith("Unzustellbar") ? "Diese E-Mail wurde nicht zugestellt." : "Diese E-Mail wurde nicht gesendet."}</p>
          <p className="mt-0.5 text-ink-2">{message.lastError ?? message.statusReason ?? "Der Grund ist nicht bekannt."}</p>
        </Note>
      ) : status === "QUEUED" && message.attempts > 0 ? (
        <Note>
          <span className="font-medium text-ink">Versand verzögert.</span> {sentence(message.statusReason)} {message.nextAttemptAt ? `Nächster automatischer Versuch ${formatRelative(message.nextAttemptAt)}.` : ""}
        </Note>
      ) : null}
      {message.ticket ? (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-2">
          Antwort in
          <Link href={`/tickets/${message.ticket.number}`} className="font-medium text-accent hover:underline">
            Ticket #{message.ticket.number} {message.ticket.subject}
          </Link>
          <StatusBadge status={message.ticket.status} />
          <span>{message.ticket.organization.name}</span>
        </p>
      ) : null}
      <div className="rounded-lg border border-line bg-surface px-4 py-3.5">
        <MailMessageView message={message} showSubject={false} />
      </div>
    </DetailFrame>
  );
}

// ───────────────────────────── Bildschirm ─────────────────────────────

function tabCount(tab: TabKey, status: MailStatusDto | undefined): number {
  if (!status) return 0;
  if (tab === "unassigned") return status.counts.unassigned;
  if (tab === "failed") return status.counts.failedInbound;
  if (tab === "outbox") return status.counts.failedOutbound;
  return 0;
}

/**
 * „E-Mail-Eingang“: E-Mails, die nicht von selbst zu einem Ticket wurden (nicht zugeordnet, aussortiert,
 * fehlgeschlagen), und der Ausgang mit fehlgeschlagenen und wartenden Antworten.
 */
export function MailInboxScreen() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const status = useMailStatus();
  const canTriage = status.data?.canTriage ?? false;
  const selectedId = params.get("message");
  const selected = useMailMessage(selectedId);

  const tabs: { key: TabKey; label: string }[] = [
    ...(canTriage ? ([{ key: "unassigned", label: "Nicht zugeordnet" }, { key: "ignored", label: "Aussortiert" }, { key: "failed", label: "Fehlgeschlagen" }] as const) : []),
    { key: "outbox", label: "Ausgang" },
  ];
  const requested = params.get("tab") as TabKey | null;
  // Ohne ausdrücklich gewählten Bereich folgt die Ansicht der ausgewählten E-Mail (Sprung aus einer Benachrichtigung).
  const tab: TabKey = (requested && tabs.some((t) => t.key === requested) ? requested : null) ?? (selected.data ? tabOfMessage(selected.data) : null) ?? (canTriage ? "unassigned" : "outbox");
  const outboxParam = params.get("status") as OutboxStatus | null;
  const outboxStatus: OutboxStatus = outboxParam && OUTBOX_STATUSES.includes(outboxParam) ? outboxParam : selected.data?.direction === "OUTBOUND" && OUTBOX_STATUSES.includes(selected.data.status as OutboxStatus) && !requested ? (selected.data.status as OutboxStatus) : "FAILED";

  const go = (next: { tab?: TabKey; status?: OutboxStatus | null; message?: string | null }) => {
    const query = new URLSearchParams();
    const nextTab = next.tab ?? tab;
    query.set("tab", nextTab);
    const nextStatus = next.status === undefined ? outboxStatus : next.status;
    if (nextTab === "outbox" && nextStatus && nextStatus !== "FAILED") query.set("status", nextStatus);
    const message = next.message === undefined ? selectedId : next.message;
    if (message) query.set("message", message);
    router.replace(`${pathname}?${query.toString()}`, { scroll: false });
  };

  const triageTab = tab === "outbox" ? null : tab;
  const inbox = useMailInbox(triageTab ? TRIAGE_STATUS[triageTab] : "UNASSIGNED", status.isSuccess && canTriage && triageTab !== null);
  const outbox = useMailOutbox(outboxStatus, status.isSuccess && tab === "outbox");
  const inboxItems = inbox.data?.pages.flatMap((p) => p.items) ?? [];
  const outboxItems = outbox.data?.pages.flatMap((p) => p.items) ?? [];
  const ids = tab === "outbox" ? outboxItems.map((i) => i.id) : inboxItems.map((i) => i.id);

  // J/K wie in der Ticketliste: nächste bzw. vorherige E-Mail.
  const step = (delta: number) => {
    if (ids.length === 0) return;
    const index = selectedId ? ids.indexOf(selectedId) : -1;
    const next = ids[Math.min(ids.length - 1, Math.max(0, index + delta))];
    if (next) go({ message: next });
  };
  useHotkeys({ j: () => step(1), k: () => step(-1) });

  // Ändern sich die Zähler (neue E-Mail eingegangen, Versand abgeschlossen), folgen die Listen sofort.
  const qc = useQueryClient();
  const counts = status.data?.counts;
  const countsKey = counts ? `${counts.unassigned}/${counts.failedInbound}/${counts.failedOutbound}/${counts.queuedOutbound}` : "";
  const lastCounts = React.useRef(countsKey);
  React.useEffect(() => {
    if (lastCounts.current && countsKey && lastCounts.current !== countsKey) {
      void qc.invalidateQueries({ queryKey: ["mail", "inbox"] });
      void qc.invalidateQueries({ queryKey: ["mail", "outbox"] });
    }
    lastCounts.current = countsKey;
  }, [countsKey, qc]);

  const notFound = selected.error instanceof ApiError && selected.error.status === 404;

  if (status.isLoading) {
    return (
      <div className="space-y-3 p-5">
        <Skeleton className="h-7 w-1/3" />
        <Skeleton className="h-40" />
      </div>
    );
  }
  if (status.error) return <EmptyState title="Der E-Mail-Eingang konnte nicht geladen werden" hint={status.error.message} action={<Button onClick={() => status.refetch()}>Erneut versuchen</Button>} />;

  const mailbox = status.data?.mailbox ?? null;
  const banner = !status.data?.enabled
    ? "Die E-Mail-Anbindung ist nicht eingerichtet: Es werden keine E-Mails abgerufen oder gesendet."
    : mailbox && !mailbox.isActive
      ? "Die E-Mail-Anbindung ist pausiert: Solange ein Administrator sie nicht fortsetzt, werden keine E-Mails abgerufen oder gesendet."
      : mailbox?.lastSyncError
        ? `Der letzte Abruf des Postfachs ist fehlgeschlagen (${formatRelative(mailbox.lastSyncErrorAt)}): ${mailbox.lastSyncError}`
        : null;

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-4 border-b border-line bg-surface px-4">
        <h1 className="shrink-0 py-2 text-[15px] font-semibold">E-Mail-Eingang</h1>
        <div role="tablist" aria-label="Bereich" className="scroll-thin flex min-w-0 self-stretch overflow-x-auto">
          {tabs.map((t) => {
            const count = tabCount(t.key, status.data);
            return (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={tab === t.key}
                onClick={() => go({ tab: t.key, message: null })}
                className={cn("flex shrink-0 items-center gap-1.5 px-3 text-ink-2 hover:text-ink", tab === t.key && "font-medium text-ink shadow-[inset_0_-2px_0_var(--accent)]")}
              >
                {t.label}
                {count > 0 ? <span className="tnum rounded-full bg-surface-2 px-1.5 text-[11px] font-medium text-ink-2">{count}</span> : null}
              </button>
            );
          })}
        </div>
      </div>
      {banner ? (
        <p role="status" className="shrink-0 border-b border-line bg-surface-2 px-4 py-1.5 text-[12px] text-ink-2">
          {banner}
        </p>
      ) : null}

      <div className="flex min-h-0 flex-1">
        {/* Liste – auf schmalen Bildschirmen weicht sie der geöffneten E-Mail. */}
        <section aria-label={tabs.find((t) => t.key === tab)?.label} className={cn("flex w-full shrink-0 flex-col border-r border-line bg-surface lg:w-[25rem]", selectedId && "max-lg:hidden")}>
          {tab === "outbox" ? (
            <>
              <div role="group" aria-label="Zustand der ausgehenden E-Mails" className="flex shrink-0 flex-wrap gap-0.5 border-b border-line px-2.5 py-1.5">
                {OUTBOX_STATUSES.map((s) => (
                  <button
                    key={s}
                    type="button"
                    aria-pressed={outboxStatus === s}
                    onClick={() => go({ tab: "outbox", status: s, message: null })}
                    className={cn("h-6 rounded-md px-1.5 text-[12px] font-medium", outboxStatus === s ? "bg-accent-soft text-accent" : "text-ink-2 hover:bg-surface-2")}
                  >
                    {MAIL_STATUS_LABEL[s]}
                  </button>
                ))}
              </div>
              <ListFrame
                label="Ausgehende E-Mails"
                loading={outbox.isLoading}
                error={outbox.error}
                hasMore={Boolean(outbox.hasNextPage)}
                loadingMore={outbox.isFetchingNextPage}
                onMore={() => void outbox.fetchNextPage()}
                empty={<EmptyState icon={<Send />} title={OUTBOX_EMPTY[outboxStatus].title} hint={OUTBOX_EMPTY[outboxStatus].hint} />}
              >
                {outboxItems.map((item) => (
                  <OutboxRow key={item.id} item={item} selected={item.id === selectedId} onSelect={() => go({ message: item.id })} />
                ))}
              </ListFrame>
            </>
          ) : (
            <ListFrame
              label="Eingegangene E-Mails"
              loading={inbox.isLoading}
              error={inbox.error}
              hasMore={Boolean(inbox.hasNextPage)}
              loadingMore={inbox.isFetchingNextPage}
              onMore={() => void inbox.fetchNextPage()}
              empty={<EmptyState icon={tab === "failed" ? <MailWarning /> : <Inbox />} title={EMPTY[tab].title} hint={EMPTY[tab].hint} />}
            >
              {inboxItems.map((item) => (
                <InboxRow key={item.id} item={item} selected={item.id === selectedId} onSelect={() => go({ message: item.id })} />
              ))}
            </ListFrame>
          )}
        </section>

        {/* Detail */}
        <section aria-label="Ausgewählte E-Mail" className={cn("min-w-0 flex-1", !selectedId && "max-lg:hidden")}>
          {!selectedId ? (
            <div className="flex h-full items-center justify-center">
              <EmptyState title="Keine E-Mail ausgewählt" hint="Wählen Sie links eine E-Mail aus, um sie zu lesen und zu bearbeiten." />
            </div>
          ) : notFound ? (
            <EmptyState
              title="Diese E-Mail wurde nicht gefunden"
              hint="Sie existiert nicht (mehr) oder gehört zu einem Bereich, auf den Sie keinen Zugriff haben."
              action={<Button onClick={() => go({ message: null })}>Zur Liste</Button>}
            />
          ) : selected.error ? (
            <EmptyState title="Die E-Mail konnte nicht geladen werden" hint={selected.error.message} action={<Button onClick={() => selected.refetch()}>Erneut versuchen</Button>} />
          ) : !selected.data ? (
            <DetailLoading onBack={() => go({ message: null })} />
          ) : selected.data.direction === "OUTBOUND" ? (
            <OutboundDetail key={selected.data.id} message={selected.data} mailActive={mailIsActive(status.data)} onBack={() => go({ message: null })} />
          ) : (
            <InboundDetail key={selected.data.id} message={selected.data} canTriage={canTriage} onBack={() => go({ message: null })} onGone={() => go({ message: null })} />
          )}
        </section>
      </div>
    </div>
  );
}
