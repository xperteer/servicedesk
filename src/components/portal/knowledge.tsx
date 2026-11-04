"use client";

import { ArrowLeft, Search } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { RichHtml } from "@/components/common/rich-html";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import { ApiError } from "@/lib/client/api";
import { usePortalArticle, usePortalArticles } from "@/lib/client/portal";
import { cn } from "@/lib/utils";
import { usePortal, usePortalText } from "./context";
import { PortalBand, PortalFooter, PortalMain } from "./shell";

/** Wissensartikel: freigegebene Artikel für alle Kunden und für die eigene Firma, mit Suche. */
export function PortalKnowledgeList() {
  const { href, loginPath } = usePortal();
  const { t: all } = usePortalText();
  const t = all.knowledge;
  const [text, setText] = React.useState("");
  const [q, setQ] = React.useState("");
  React.useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const articles = usePortalArticles(loginPath, q);
  /** Gewählte Kategorie: null = alle, "" = ohne Kategorie. */
  const [category, setCategory] = React.useState<string | null>(null);
  return (
    <>
      <PortalBand title={t.title} subtitle={t.subtitle}>
        <label className="relative mt-6 block max-w-xl">
          <span className="sr-only">{t.search}</span>
          <Search className="pointer-events-none absolute top-1/2 left-4 size-[18px] -translate-y-1/2 text-ink-3" aria-hidden />
          <input
            type="search"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t.searchPlaceholder}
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
          <CategorizedArticles items={articles.data.items} category={category} onCategory={setCategory} grouped={!q} />
        ) : (
          <div className="rounded-xl border border-line bg-surface px-6 py-12 text-center">
            <p className="text-[17px] font-medium">{q ? t.noneFound : t.none}</p>
            <p className="mt-1.5 text-ink-3">
              {t.askUs}{" "}
              <Link href={href("/tickets/neu")} className="font-medium text-accent underline underline-offset-2">
                {t.newTicket}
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
  const { t: all, fmt } = usePortalText();
  const t = all.knowledge;
  const article = usePortalArticle(loginPath, number);
  const notFound = article.error instanceof ApiError && article.error.status === 404;
  const a = article.data;
  return (
    <>
      <PortalBand
        eyebrow={
          <Link href={href("/wissen")} className="inline-flex items-center gap-1.5 hover:text-band-ink">
            <ArrowLeft className="size-4" /> {t.back}
          </Link>
        }
        title={notFound ? t.notFound : a ? a.title : <Skeleton className="h-9 w-72 bg-white/15" />}
        subtitle={a ? `${t.updated(fmt.date(a.updatedAt))}${a.forYourCompany ? t.forYourCompanySuffix : ""}` : undefined}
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

type ArticleItem = NonNullable<ReturnType<typeof usePortalArticles>["data"]>["items"][number] & { category?: string | null };

/**
 * Artikel nach Kategorie: oben Auswahl der Kategorien (nur wenn es welche gibt), darunter ohne Suche nach Kategorie
 * gegliedert, mit Suche als eine nach Treffern geordnete Liste. Artikel ohne Kategorie stehen unter „Weitere Artikel“.
 */
function CategorizedArticles({ items, category, onCategory, grouped }: { items: ArticleItem[]; category: string | null; onCategory: (c: string | null) => void; grouped: boolean }) {
  const { t: all } = usePortalText();
  const t = all.knowledge;
  const names: string[] = [...new Set(items.map((a): string => a.category ?? ""))].filter((n) => n !== "").sort((a, b) => a.localeCompare(b, "de"));
  const hasOther = items.some((a) => !a.category);
  const visible = category === null ? items : items.filter((a) => (a.category ?? "") === category);
  // Ohne Gliederung eine einzige Gruppe ohne Überschrift (`name` undefined); `null` steht für „Weitere Artikel“.
  const groups: { name: string | null | undefined; items: ArticleItem[] }[] =
    grouped && category === null && names.length > 0
      ? [...names.map((n) => ({ name: n as string | null, items: visible.filter((a) => a.category === n) })), ...(hasOther ? [{ name: null, items: visible.filter((a) => !a.category) }] : [])]
      : [{ name: undefined, items: visible }];
  const chip = (label: string, value: string | null) => (
    <button
      key={label}
      type="button"
      aria-pressed={category === value}
      onClick={() => onCategory(value)}
      className={cn(
        "rounded-full border px-3.5 py-1.5 text-[13px] font-medium transition-colors pointer-coarse:py-2",
        category === value ? "border-accent bg-accent text-accent-ink" : "border-line bg-surface text-ink-2 hover:border-accent hover:text-accent",
      )}
    >
      {label}
    </button>
  );
  return (
    <div className="space-y-5">
      {names.length > 0 ? (
        <div role="group" aria-label={t.categories} className="flex flex-wrap gap-2" data-testid="portal-knowledge-categories">
          {chip(t.allCategories, null)}
          {names.map((n) => chip(n, n))}
          {hasOther ? chip(t.otherCategory, "") : null}
        </div>
      ) : null}
      {groups.map((g, i) => (
        <section key={g.name ?? `group-${i}`} aria-label={g.name === undefined ? undefined : (g.name ?? t.otherCategory)}>
          {groups.length > 1 ? <h2 className="mb-2 text-[15px] font-semibold">{g.name ?? t.otherCategory}</h2> : null}
          <ArticleList items={g.items} />
        </section>
      ))}
    </div>
  );
}

function ArticleList({ items }: { items: ArticleItem[] }) {
  const { href } = usePortal();
  const { t: all } = usePortalText();
  const t = all.knowledge;
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
      {items.map((a) => (
        <li key={a.number}>
          <Link href={href(`/wissen/${a.number}`)} className="group block px-5 py-4 transition-colors hover:bg-surface-2/60">
            <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="font-semibold group-hover:text-accent">{a.title}</span>
              {a.forYourCompany ? <span className="rounded-full bg-progress-soft px-2 py-px text-[12px] font-medium text-progress">{t.forYourCompany}</span> : null}
            </span>
            <span className="mt-1 line-clamp-2 block text-[14px] text-ink-2">{a.excerpt}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
