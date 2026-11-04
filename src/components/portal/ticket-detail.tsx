"use client";

/* eslint-disable @next/next/no-img-element -- Marke und Anhänge aus dem eigenen Speicher */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CheckCircle2, Clock, Download, FileText } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { toast } from "sonner";
import { RichHtml } from "@/components/common/rich-html";
import { Avatar, ErrorNote, Skeleton } from "@/components/ui/misc";
import { useConfirm } from "@/components/ui/confirm";
import { ApiError } from "@/lib/client/api";
import { portalFetch, usePortalApiBase, usePortalTicket, type PortalTicketDto } from "@/lib/client/portal";
import { cn } from "@/lib/utils";
import { usePortal, usePortalText } from "./context";
import { FilePicker } from "./files";
import { PortalBand, PortalFooter, PortalMain } from "./shell";
import { PortalStatusPill } from "./status";
import { SurveyForm } from "./survey";

type Message = PortalTicketDto["messages"][number];

function SupportAvatar({ src }: { src: string | null }) {
  if (src) return <img src={src} alt="" width={36} height={36} loading="lazy" className="size-9 shrink-0 rounded-full object-cover" />;
  return (
    <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-band" aria-hidden>
      <img src="/brand/xperteer-mark-white.png" alt="" width={16} height={16} />
    </span>
  );
}

function Attachments({ items }: { items: Message["attachments"] }) {
  const { t, fmt } = usePortalText();
  const { attachments: base } = usePortalApiBase();
  if (items.length === 0) return null;
  const images = items.filter((a) => a.inline);
  const files = items.filter((a) => !a.inline);
  return (
    <div className="mt-3 space-y-2">
      {images.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {images.map((a) => (
            <a key={a.id} href={`${base}/${a.id}?inline=1`} target="_blank" rel="noopener" className="block overflow-hidden rounded-lg border border-line" title={a.fileName}>
              <img src={`${base}/${a.id}?inline=1`} alt={a.fileName} className="h-24 w-auto max-w-48 object-cover" />
            </a>
          ))}
        </div>
      ) : null}
      {files.length > 0 ? (
        <ul className="flex flex-wrap gap-2" aria-label={t.detail.attachments}>
          {files.map((a) => (
            <li key={a.id}>
              <a href={`${base}/${a.id}`} className="inline-flex max-w-full items-center gap-2 rounded-lg border border-line bg-surface px-3 py-1.5 text-[13px] hover:border-accent hover:text-accent">
                <FileText className="size-4 shrink-0 text-ink-3" aria-hidden />
                <span className="truncate">{a.fileName}</span>
                <span className="shrink-0 text-ink-3">{fmt.bytes(a.sizeBytes)}</span>
                <Download className="size-3.5 shrink-0 text-ink-3" aria-hidden />
              </a>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function MessageItem({ m }: { m: Message }) {
  const { t, fmt } = usePortalText();
  const support = m.from === "support";
  return (
    <li className="flex gap-3 sm:gap-4">
      {support ? <SupportAvatar src={m.authorAvatarUrl} /> : <Avatar name={m.authorName} size={36} />}
      <article className={cn("min-w-0 flex-1 rounded-xl border px-4 py-3.5 sm:px-5", support ? "border-line bg-surface" : "border-accent/20 bg-accent-soft/50")}>
        <header className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <span className="font-semibold">
            {m.own ? t.detail.you : m.authorName}
            {support ? <span className="ml-2 text-[13px] font-normal text-ink-3">{t.detail.support}</span> : null}
          </span>
          <time dateTime={m.createdAt} className="text-[13px] text-ink-3">
            {fmt.dateTime(m.createdAt)}
          </time>
        </header>
        <RichHtml html={m.bodyHtml} />
        <Attachments items={m.attachments} />
      </article>
    </li>
  );
}

function ReplyForm({ ticket }: { ticket: PortalTicketDto }) {
  const { loginPath, readOnly } = usePortal();
  const { t } = usePortalText();
  const qc = useQueryClient();
  const [message, setMessage] = React.useState("");
  const [files, setFiles] = React.useState<File[]>([]);
  const send = useMutation({
    mutationFn: () => {
      const body = new FormData();
      body.set("message", message);
      for (const f of files) body.append("files", f);
      return portalFetch(`/api/portal/tickets/${ticket.number}/replies`, { method: "POST", body, loginPath });
    },
    onSuccess: async () => {
      setMessage("");
      setFiles([]);
      await qc.invalidateQueries({ queryKey: ["portal"] });
      toast.success(t.detail.replySent);
    },
  });
  if (readOnly) {
    return (
      <div className="rounded-xl border border-dashed border-line-strong bg-surface-2 px-5 py-4 text-[14px] text-ink-2" data-testid="portal-preview-reply">
        Vorschau: Hier kann der Kunde antworten und Dateien anhängen.
      </div>
    );
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (message.trim()) send.mutate();
      }}
      className="rounded-xl border border-line bg-surface p-4 sm:p-5"
    >
      <label htmlFor="portal-reply" className="mb-2 block font-semibold">
        {t.detail.reply}
      </label>
      {ticket.status === "solved" ? <p className="mb-2 text-[14px] text-ink-3">{t.detail.reopenHint}</p> : null}
      <textarea
        id="portal-reply"
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        rows={5}
        maxLength={20000}
        placeholder={t.detail.replyPlaceholder}
        className="w-full rounded-lg border border-line-strong bg-surface px-3 py-2.5 leading-relaxed placeholder:text-ink-3 focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/25 focus-visible:outline-none"
      />
      <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
        <FilePicker id="portal-reply-files" files={files} onChange={setFiles} />
        <button type="submit" disabled={!message.trim() || send.isPending} className="inline-flex h-10 items-center rounded-full bg-accent px-5 font-semibold text-accent-ink transition-colors hover:bg-accent-hover disabled:opacity-50">
          {send.isPending ? t.detail.sending : t.detail.send}
        </button>
      </div>
      <ErrorNote error={send.error} className="mt-3" />
    </form>
  );
}

function Facts({ ticket }: { ticket: PortalTicketDto }) {
  const { loginPath, readOnly } = usePortal();
  const { t, fmt } = usePortalText();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const solve = useMutation({
    mutationFn: () => portalFetch(`/api/portal/tickets/${ticket.number}/solve`, { method: "POST", loginPath }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["portal"] });
      toast.success(t.detail.solvedToast);
    },
  });
  const rows: [string, string][] = [
    [t.detail.opened, fmt.date(ticket.createdAt)],
    [t.detail.lastActivity, fmt.dateTime(ticket.lastActivityAt)],
    ...(ticket.openedBy ? ([[t.detail.openedBy, ticket.openedByYou ? t.detail.you : ticket.openedBy]] as [string, string][]) : []),
    ...(ticket.requestedPriority ? ([[t.detail.yourUrgency, t.priority[ticket.requestedPriority]]] as [string, string][]) : []),
  ];
  return (
    <aside className="space-y-4 lg:sticky lg:top-6">
      <div className="rounded-xl border border-line bg-surface p-4 sm:p-5">
        <dl className="space-y-3 text-[14px]">
          {rows.map(([label, value]) => (
            <div key={label}>
              <dt className="text-[13px] text-ink-3">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        {ticket.expectedResponse ? (
          <div className="mt-4 flex gap-2.5 rounded-lg bg-accent-soft px-3 py-2.5 text-[14px]" data-expected-response>
            <Clock className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
            <p>
              {t.detail.expected(fmt.dateTime(ticket.expectedResponse.dueAt))}
              {ticket.expectedResponse.firstResponse ? <span className="mt-0.5 block text-[13px] text-ink-2">{t.detail.usually(ticket.expectedResponse.firstResponse, ticket.expectedResponse.businessHours)}</span> : null}
            </p>
          </div>
        ) : null}
        {ticket.canMarkSolved && !readOnly ? (
          <div className="mt-5 border-t border-line pt-4">
            <p className="mb-3 text-[14px] text-ink-2">{t.detail.doneQuestion}</p>
            <button
              type="button"
              disabled={solve.isPending}
              onClick={async () => {
                if (await confirm({ title: t.detail.solveTitle, description: t.detail.solveDescription, confirmLabel: t.detail.solveConfirm, cancelLabel: t.detail.cancel })) solve.mutate();
              }}
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-full border border-ok/40 bg-ok-soft font-semibold text-ok transition-colors hover:border-ok"
            >
              <CheckCircle2 className="size-[18px]" /> {t.detail.solve}
            </button>
            <ErrorNote error={solve.error} className="mt-2" />
          </div>
        ) : null}
      </div>
    </aside>
  );
}

/** Ein Ticket: öffentlicher Verlauf, Antworten, „Problem gelöst“. */
export function PortalTicketDetail({ number }: { number: number }) {
  const { href, loginPath, readOnly } = usePortal();
  const { t } = usePortalText();
  const router = useRouter();
  const ticket = usePortalTicket(loginPath, number);
  const data = ticket.data;
  React.useEffect(() => {
    if (data && "mergedInto" in data) router.replace(href(`/tickets/${data.mergedInto}`));
  }, [data, href, router]);

  const notFound = ticket.error instanceof ApiError && ticket.error.status === 404;
  const detail = data && !("mergedInto" in data) ? data : null;
  const back = (
    <Link href={href("/")} className="inline-flex items-center gap-1.5 hover:text-band-ink">
      <ArrowLeft className="size-4" /> {t.detail.back}
    </Link>
  );

  if (notFound) {
    return (
      <>
        <PortalBand eyebrow={back} title={t.detail.notFound} subtitle={t.detail.notFoundHint} />
        <PortalFooter />
      </>
    );
  }

  return (
    <>
      <PortalBand
        eyebrow={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {back}
            <span className="tnum text-band-ink-2">{t.detail.ticket(number)}</span>
          </span>
        }
        title={detail ? detail.subject : <Skeleton className="h-9 w-72 bg-white/15" />}
        actions={detail ? <PortalStatusPill status={detail.status} className="text-[14px]" /> : null}
      />
      <PortalMain>
        <ErrorNote error={notFound ? null : ticket.error} />
        {detail ? (
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_17rem]">
            <div className="min-w-0 space-y-5">
              {detail.remoteSupport.map((r) => (
                <section key={r.id} aria-label={t.detail.remoteRegion} className="flex flex-wrap items-center gap-x-5 gap-y-3 rounded-xl border border-accent/30 bg-accent-soft p-4 sm:p-5" data-portal-remote>
                  <div className="min-w-0 flex-1 basis-64">
                    <h2 className="font-semibold text-ink">{t.detail.remoteTitle}</h2>
                    <p className="mt-1 text-[14px] text-ink-2">{t.detail.remoteText}</p>
                  </div>
                  <a href={r.link} target="_blank" rel="noopener noreferrer" className="inline-flex h-11 shrink-0 items-center rounded-full bg-accent px-6 font-semibold text-accent-ink transition-colors hover:bg-accent-hover max-sm:w-full max-sm:justify-center">
                    {t.detail.remoteButton}
                  </a>
                </section>
              ))}
              {detail.survey && !readOnly ? (
                <section aria-label={t.detail.surveyRegion} className="rounded-xl border border-accent/30 bg-surface p-4 sm:p-5" data-portal-survey>
                  <p className="mb-3 text-[13px] text-ink-3">{t.detail.surveyIntro}</p>
                  <SurveyForm key={`${detail.survey.state}-${detail.survey.rating ?? ""}`} initial={detail.survey} action={`/api/portal/tickets/${detail.number}/survey`} compact />
                </section>
              ) : null}
              <ol className="space-y-4" aria-label={t.detail.timeline}>
                {detail.messages.map((m) => (
                  <MessageItem key={m.id} m={m} />
                ))}
              </ol>
              {detail.canReply ? (
                <ReplyForm ticket={detail} />
              ) : (
                <div className="rounded-xl border border-line bg-surface-2 px-5 py-4 text-ink-2">
                  {t.detail.closedBefore}{" "}
                  <Link href={href("/tickets/neu")} className="font-medium text-accent underline underline-offset-2">
                    {t.detail.closedLink}
                  </Link>
                  {t.detail.closedAfter}
                </div>
              )}
            </div>
            <Facts ticket={detail} />
          </div>
        ) : ticket.isLoading ? (
          <div className="space-y-4">
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
          </div>
        ) : null}
      </PortalMain>
      <PortalFooter />
    </>
  );
}
