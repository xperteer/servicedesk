"use client";

import { ArrowLeft, Search } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { RichHtml } from "@/components/common/rich-html";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import { ApiError } from "@/lib/client/api";
import { usePortalArticle, usePortalArticles } from "@/lib/client/portal";
import { formatDate } from "@/lib/format";
import { usePortal } from "./context";
import { PortalBand, PortalFooter, PortalMain } from "./shell";

/** Wissensartikel: freigegebene Artikel für alle Kunden und für die eigene Firma, mit Suche. */
export function PortalKnowledgeList() {
  const { href, loginPath } = usePortal();
  const [text, setText] = React.useState("");
  const [q, setQ] = React.useState("");
  React.useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const articles = usePortalArticles(loginPath, q);
  return (
    <>
      <PortalBand title="Wissen" subtitle="Anleitungen und Lösungen des xperteer Supports – vielleicht ist Ihre Frage schon beantwortet.">
        <label className="relative mt-6 block max-w-xl">
          <span className="sr-only">Wissensartikel durchsuchen</span>
          <Search className="pointer-events-none absolute top-1/2 left-4 size-[18px] -translate-y-1/2 text-ink-3" aria-hidden />
          <input
            type="search"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Wonach suchen Sie?"
            className="h-12 w-full rounded-full border-0 bg-surface pr-5 pl-11 text-[15px] text-ink shadow-sm placeholder:text-ink-3 focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:outline-none"
          />
        </label>
      </PortalBand>
      <PortalMain>
        <ErrorNote error={articles.error} />
        {articles.isLoading ? (
          <div className="space-y-3">
            <Skeleton className="h-20" />
            <Skeleton className="h-20" />
          </div>
        ) : articles.data && articles.data.items.length > 0 ? (
          <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
            {articles.data.items.map((a) => (
              <li key={a.number}>
                <Link href={href(`/wissen/${a.number}`)} className="group block px-5 py-4 transition-colors hover:bg-surface-2/60">
                  <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <span className="font-semibold group-hover:text-accent">{a.title}</span>
                    {a.forYourCompany ? <span className="rounded-full bg-progress-soft px-2 py-px text-[12px] font-medium text-progress">Für Ihr Unternehmen</span> : null}
                  </span>
                  <span className="mt-1 line-clamp-2 block text-[14px] text-ink-2">{a.excerpt}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <div className="rounded-xl border border-line bg-surface px-6 py-12 text-center">
            <p className="text-[17px] font-medium">{q ? "Dazu haben wir noch keinen Artikel." : "Noch keine Artikel veröffentlicht."}</p>
            <p className="mt-1.5 text-ink-3">
              Fragen Sie uns direkt:{" "}
              <Link href={href("/tickets/neu")} className="font-medium text-accent underline underline-offset-2">
                neues Ticket eröffnen
              </Link>
              .
            </p>
          </div>
        )}
      </PortalMain>
      <PortalFooter />
    </>
  );
}

export function PortalArticleView({ number }: { number: number }) {
  const { href, loginPath } = usePortal();
  const article = usePortalArticle(loginPath, number);
  const notFound = article.error instanceof ApiError && article.error.status === 404;
  const a = article.data;
  return (
    <>
      <PortalBand
        eyebrow={
          <Link href={href("/wissen")} className="inline-flex items-center gap-1.5 hover:text-band-ink">
            <ArrowLeft className="size-4" /> Wissen
          </Link>
        }
        title={notFound ? "Artikel nicht gefunden" : a ? a.title : <Skeleton className="h-9 w-72 bg-white/15" />}
        subtitle={a ? `Aktualisiert am ${formatDate(a.updatedAt)}${a.forYourCompany ? " · für Ihr Unternehmen" : ""}` : undefined}
      />
      <PortalMain>
        <ErrorNote error={notFound ? null : article.error} />
        {a ? (
          <article className="max-w-3xl rounded-xl border border-line bg-surface px-5 py-6 sm:px-8 sm:py-8">
            <RichHtml html={a.bodyHtml} />
            {a.tags.length > 0 ? (
              <p className="mt-6 flex flex-wrap gap-2 border-t border-line pt-4">
                {a.tags.map((t) => (
                  <span key={t} className="rounded-full bg-surface-2 px-2.5 py-0.5 text-[13px] text-ink-2">
                    {t}
                  </span>
                ))}
              </p>
            ) : null}
          </article>
        ) : article.isLoading ? (
          <Skeleton className="h-64 max-w-3xl" />
        ) : null}
      </PortalMain>
      <PortalFooter />
    </>
  );
}
