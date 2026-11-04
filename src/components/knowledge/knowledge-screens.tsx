"use client";

import { BookOpen, ChevronLeft, Pencil, Plus, Search, Sparkles, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { toast } from "sonner";
import { RichTextEditor } from "@/components/common/editor";
import { Picker } from "@/components/common/picker";
import { RichHtml } from "@/components/common/rich-html";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Field, Input, Label, NativeSelect } from "@/components/ui/input";
import { EmptyState, ErrorNote, Skeleton } from "@/components/ui/misc";
import type { KnowledgeArticleStatus } from "@/generated/prisma/enums";
import { ApiError } from "@/lib/client/api";
import { useDeleteKnowledge, useKnowledgeArticle, useKnowledgeList, useSaveKnowledge, type KnowledgeArticleDto } from "@/lib/client/ai";
import { showError, useCan, useMeta } from "@/lib/client/queries";
import { formatDateTime, formatRelative } from "@/lib/format";
import { KNOWLEDGE_STATUS_LABEL } from "@/lib/labels";
import { cn } from "@/lib/utils";

/**
 * Wissen: Artikel des Support-Teams – geschrieben und freigegeben von Mitarbeitern. „Freigegeben“ fließt in „Ähnliche
 * Tickets & Wissen“ und in die KI-Analyse ein; Entwürfe und veraltete Artikel nicht.
 */

const STATUS_STYLE: Record<KnowledgeArticleStatus, string> = {
  DRAFT: "bg-warn-soft text-warn",
  RELEASED: "bg-ok-soft text-ok",
  OUTDATED: "border border-line text-ink-3",
};

export function KnowledgeStatusBadge({ status }: { status: KnowledgeArticleStatus }) {
  return <span className={cn("inline-flex h-5 items-center rounded px-1.5 text-[11px] font-medium whitespace-nowrap", STATUS_STYLE[status])}>{KNOWLEDGE_STATUS_LABEL[status]}</span>;
}

export function KnowledgeListScreen() {
  const router = useRouter();
  const meta = useMeta();
  const canWrite = useCan("knowledge.write");
  const [text, setText] = React.useState("");
  const [q, setQ] = React.useState("");
  const [status, setStatus] = React.useState<"" | KnowledgeArticleStatus>("");
  const [scope, setScope] = React.useState("");
  React.useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const list = useKnowledgeList({ q: q || undefined, status: status || undefined, organizationId: scope || undefined });
  const items = list.data?.items ?? [];

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b border-line bg-surface px-4 py-2">
        <h1 className="text-[15px] font-semibold">Wissen</h1>
        <span className="tnum text-ink-3">{list.data ? list.data.total : ""}</span>
        {canWrite ? (
          <Button variant="primary" size="sm" className="ml-auto" asChildLink href="/knowledge/new">
            <Plus /> Neuer Artikel
          </Button>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-3 border-b border-line bg-surface px-4 py-1.5">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-ink-3" />
          <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Titel, Inhalt, Schlagwort" aria-label="Wissen durchsuchen" className="h-7 w-72 pl-7 text-[12px]" />
        </div>
        <NativeSelect aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value as "" | KnowledgeArticleStatus)} className="h-7 w-40 text-[12px]">
          <option value="">Alle Status</option>
          {(Object.keys(KNOWLEDGE_STATUS_LABEL) as KnowledgeArticleStatus[]).map((s) => (
            <option key={s} value={s}>
              {KNOWLEDGE_STATUS_LABEL[s]}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect aria-label="Gültigkeit" value={scope} onChange={(e) => setScope(e.target.value)} className="h-7 w-52 text-[12px]">
          <option value="">Alle Artikel</option>
          <option value="global">Nur allgemeine</option>
          {meta.data?.organizations.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-auto bg-surface">
        <ErrorNote error={list.error} className="m-3" />
        {list.isLoading ? <Skeleton className="m-4 h-24" /> : null}
        <ul>
          {items.map((a) => (
            <li key={a.id} className="border-b border-line">
              <Link href={`/knowledge/${a.number}`} className="block px-4 py-2.5 hover:bg-surface-2/70">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{a.title}</span>
                  <KnowledgeStatusBadge status={a.status} />
                  {a.aiGenerated && a.status === "DRAFT" ? <span className="rounded bg-violet-soft px-1.5 text-[11px] font-medium text-violet">KI-Entwurf</span> : null}
                  <span className="ml-auto text-[12px] text-ink-3">{a.organization ? a.organization.name : "Allgemein"} · {formatRelative(a.updatedAt)}</span>
                </span>
                <span className="mt-0.5 block truncate text-[12px] text-ink-3">
                  {a.category ? <span className="mr-1.5 rounded bg-surface-2 px-1.5 py-px text-[11px] font-medium text-ink-2">{a.category}</span> : null}
                  {a.excerpt}
                </span>
                {a.tags.length ? <span className="mt-0.5 block text-[11px] text-ink-3">{a.tags.map((t) => `#${t}`).join(" ")}</span> : null}
              </Link>
            </li>
          ))}
        </ul>
        {list.isSuccess && items.length === 0 ? (
          <EmptyState
            icon={<BookOpen />}
            title={q || status || scope ? "Keine passenden Artikel" : "Noch keine Wissensartikel"}
            hint={q || status || scope ? "Suchbegriff oder Filter ändern." : "Wissensartikel halten Lösungen fest, die immer wieder gebraucht werden – von Hand oder als KI-Entwurf aus einem gelösten Ticket („Weitere Aktionen“ im Ticket)."}
            action={canWrite && !q ? <Button variant="primary" onClick={() => router.push("/knowledge/new")}><Plus /> Neuer Artikel</Button> : undefined}
          />
        ) : null}
      </div>
    </div>
  );
}

function ArticleForm({ article, onDone }: { article?: KnowledgeArticleDto; onDone: (saved: { number: number }) => void }) {
  const meta = useMeta();
  const list = useKnowledgeList({});
  const save = useSaveKnowledge(article?.id);
  const canCreateGlobal = list.data?.canCreateGlobal ?? false;
  const [title, setTitle] = React.useState(article?.title ?? "");
  const [bodyHtml, setBodyHtml] = React.useState(article?.bodyHtml ?? "");
  const [status, setStatus] = React.useState<KnowledgeArticleStatus>(article?.status ?? "DRAFT");
  const [organizationId, setOrganizationId] = React.useState<string | null>(article ? (article.organization?.id ?? null) : null);
  const [tags, setTags] = React.useState<string[]>(article?.tags ?? []);
  const [category, setCategory] = React.useState(article?.category ?? "");
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    save.mutate({ title, bodyHtml, status, organizationId, tags, category: category.trim() || null }, { onSuccess: (saved) => (toast.success(article ? "Artikel gespeichert" : "Artikel angelegt"), onDone(saved)) });
  };
  return (
    <form onSubmit={submit} className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_17rem]">
      <div className="min-w-0 space-y-4 rounded-lg border border-line bg-surface p-4">
        <Field label="Titel">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} required minLength={3} maxLength={200} placeholder="z. B. Druck aus SAP Business One bricht mit Fehler -1102 ab" autoFocus={!article} />
        </Field>
        <div>
          <Label>Inhalt</Label>
          <div className="rounded-md border border-line-strong bg-surface focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25">
            <RichTextEditor ariaLabel="Inhalt des Artikels" initialHtml={article?.bodyHtml} onChange={setBodyHtml} minHeight={260} placeholder="Problem, Ursache und Lösung in nachvollziehbaren Schritten …" />
          </div>
        </div>
        <ErrorNote error={save.error} />
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={save.isPending}>
            {article ? "Artikel speichern" : "Artikel anlegen"}
          </Button>
        </div>
      </div>
      <aside className="space-y-4">
        <Field label="Status" hint="Nur freigegebene Artikel nutzen die Ähnlichkeitssuche und die KI-Analyse.">
          <NativeSelect value={status} onChange={(e) => setStatus(e.target.value as KnowledgeArticleStatus)}>
            {(Object.keys(KNOWLEDGE_STATUS_LABEL) as KnowledgeArticleStatus[]).map((s) => (
              <option key={s} value={s}>
                {KNOWLEDGE_STATUS_LABEL[s]}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <div>
          <Label>Gilt für</Label>
          <Picker
            label="Gilt für"
            placeholder={canCreateGlobal ? "Allgemein (alle Kunden)" : "Kunde auswählen"}
            searchPlaceholder="Kunde suchen …"
            options={meta.data?.organizations.map((o) => ({ value: o.id, label: o.name })) ?? []}
            value={organizationId}
            onChange={setOrganizationId}
            clearable={canCreateGlobal}
          />
          <p className="mt-1 text-[12px] text-ink-3">{organizationId ? "Nur sichtbar für Benutzer mit Zugriff auf diesen Kunden." : "Allgemein: für alle Benutzer sichtbar – bitte keine Kundendaten."}</p>
        </div>
        <Field label="Kategorie" hint="Gliedert das Wissen im Kundenportal, z. B. „SAP Business One“ oder „Drucker“.">
          <Input value={category} onChange={(e) => setCategory(e.target.value)} maxLength={60} list="knowledge-categories" placeholder="Ohne Kategorie" />
          <datalist id="knowledge-categories">
            {(list.data?.categories ?? []).map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </Field>
        <div>
          <Label>Schlagwörter</Label>
          <Picker
            multiple
            label="Schlagwörter"
            placeholder="Schlagwörter hinzufügen"
            searchPlaceholder="Schlagwort eingeben …"
            options={tags.map((t) => ({ value: t, label: t }))}
            value={tags}
            onChange={setTags}
            onCreate={(text) => {
              const name = text.toLowerCase().trim().replace(/\s+/g, "-");
              if (/^[\p{L}\p{N}][\p{L}\p{N}_\-.]*$/u.test(name)) setTags((prev) => [...new Set([...prev, name])].slice(0, 20));
              else toast.error("Schlagwörter dürfen nur Buchstaben, Ziffern, Punkt, Binde- und Unterstrich enthalten.");
            }}
          />
        </div>
      </aside>
    </form>
  );
}

export function KnowledgeNewScreen() {
  const router = useRouter();
  return (
    <div className="scroll-thin h-full overflow-y-auto">
      <div className="mx-auto max-w-5xl px-5 py-5">
        <Link href="/knowledge" className="mb-2 inline-flex items-center gap-1 text-[12px] text-ink-3 hover:text-ink">
          <ChevronLeft className="size-3.5" /> Wissen
        </Link>
        <h1 className="mb-4 text-[18px] font-semibold tracking-tight">Neuer Wissensartikel</h1>
        <ArticleForm onDone={(saved) => router.replace(`/knowledge/${saved.number}`)} />
      </div>
    </div>
  );
}

export function KnowledgeArticleScreen({ id }: { id: string }) {
  const router = useRouter();
  const confirm = useConfirm();
  const article = useKnowledgeArticle(id);
  const remove = useDeleteKnowledge();
  const canWrite = useCan("knowledge.write");
  const [editing, setEditing] = React.useState(false);
  if (article.error) {
    const notFound = article.error instanceof ApiError && article.error.status === 404;
    return <EmptyState title={notFound ? "Wissensartikel wurde nicht gefunden" : "Der Artikel konnte nicht geladen werden"} hint={notFound ? "Er existiert nicht oder gehört zu einem Kunden, auf den Sie keinen Zugriff haben." : article.error.message} action={<Button asChildLink href="/knowledge">Zum Wissen</Button>} />;
  }
  const a = article.data;
  if (!a) return <Skeleton className="m-5 h-40" />;
  const editable = canWrite && a.canEdit;
  return (
    <div className="scroll-thin h-full overflow-y-auto">
      <div className="mx-auto max-w-5xl px-5 py-5">
        <Link href="/knowledge" className="mb-2 inline-flex items-center gap-1 text-[12px] text-ink-3 hover:text-ink">
          <ChevronLeft className="size-3.5" /> Wissen
        </Link>
        {editing ? (
          <>
            <h1 className="mb-4 text-[18px] font-semibold tracking-tight">Artikel bearbeiten</h1>
            <ArticleForm article={a} onDone={() => setEditing(false)} />
          </>
        ) : (
          <>
            <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h1 className="text-[20px] leading-tight font-semibold tracking-tight">{a.title}</h1>
                <p className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-ink-3">
                  <KnowledgeStatusBadge status={a.status} />
                  <span>{a.organization ? `Nur für ${a.organization.name}` : "Allgemein (alle Kunden)"}</span>
                  <span>
                    · Artikel {a.number} · zuletzt geändert {formatDateTime(a.updatedAt)}
                    {a.updatedBy ? ` von ${a.updatedBy.name}` : ""}
                  </span>
                </p>
                {a.aiGenerated ? (
                  <p className="mt-1.5 inline-flex items-center gap-1.5 rounded bg-violet-soft px-2 py-0.5 text-[12px] text-violet">
                    <Sparkles className="size-3.5" aria-hidden /> Von der KI als Entwurf vorgeschlagen{a.sourceTicket ? " – " : ""}
                    {a.sourceTicket ? (
                      <Link href={`/tickets/${a.sourceTicket.number}`} className="underline">
                        aus Ticket #{a.sourceTicket.number}
                      </Link>
                    ) : null}
                  </p>
                ) : a.sourceTicket ? (
                  <p className="mt-1 text-[12px] text-ink-3">
                    Aus <Link href={`/tickets/${a.sourceTicket.number}`} className="text-accent hover:underline">Ticket #{a.sourceTicket.number}</Link>
                  </p>
                ) : null}
              </div>
              {editable ? (
                <div className="flex gap-2">
                  <Button onClick={() => setEditing(true)}>
                    <Pencil /> Bearbeiten
                  </Button>
                  <Button
                    variant="danger"
                    disabled={remove.isPending}
                    onClick={async () => {
                      const ok = await confirm({ title: "Wissensartikel löschen?", description: "Der Artikel wird endgültig gelöscht. Das Audit-Log behält Nummer und Titel.", confirmLabel: "Löschen", danger: true });
                      if (ok) remove.mutate(a.id, { onSuccess: () => (toast.success("Artikel gelöscht"), router.push("/knowledge")), onError: showError });
                    }}
                  >
                    <Trash2 /> Löschen
                  </Button>
                </div>
              ) : null}
            </div>
            <article className="rounded-lg border border-line bg-surface px-5 py-4">
              <RichHtml html={a.bodyHtml} />
            </article>
            {a.category || a.tags.length ? (
              <p className="mt-2 text-[12px] text-ink-3">
                {a.category ? <span className="mr-2 rounded bg-surface-2 px-1.5 py-px font-medium text-ink-2">{a.category}</span> : null}
                {a.tags.map((t) => `#${t}`).join(" ")}
              </p>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
