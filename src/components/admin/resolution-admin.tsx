"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { RichTextEditor, RichTextPreview, type RichTextEditorHandle } from "@/components/common/editor";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Checkbox, Field, Input, NativeSelect } from "@/components/ui/input";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/overlays";
import { apiFetch } from "@/lib/client/api";
import { showError } from "@/lib/client/queries";
import type { Lang } from "@/lib/language";
import { cn, type Serialized } from "@/lib/utils";
import type { SolvedNoticeSettingsView } from "@/modules/survey/solved-notice";
import type { ResolutionCodeItem, ResolutionRequirement } from "@/modules/tickets/resolution";
import { EnglishFallbackNote, LanguageTabs } from "./language-tabs";
import { bodyRow, headRow, Panel, th, useAdminList, useSave } from "./shared";

/** Verwaltung → „Lösungsarten“ und Verwaltung → E-Mail → „Lösungsmeldung“ (docs/LOESUNG.md). */

type CodeDto = Serialized<ResolutionCodeItem>;
type CodesDto = { codes: CodeDto[]; requirement: ResolutionRequirement };

const REQUIREMENT_LABEL: Record<ResolutionRequirement, string> = {
  OFF: "Keine Pflicht",
  CODE: "Lösungsart muss gewählt sein",
  BOTH: "Lösungsart und Beschreibung müssen ausgefüllt sein",
};

function CodeForm({ item, onClose }: { item?: CodeDto; onClose: () => void }) {
  const [form, setForm] = React.useState({ name: item?.name ?? "", sortOrder: String(item?.sortOrder ?? 100), isActive: item?.isActive ?? true });
  const save = useMutation({
    mutationFn: () => {
      const body = { name: form.name, sortOrder: Number(form.sortOrder) || 0, isActive: form.isActive };
      return item ? apiFetch(`/api/v1/admin/resolution-codes/${item.id}`, { method: "PATCH", body }) : apiFetch("/api/v1/admin/resolution-codes", { method: "POST", body });
    },
    ...useSave("resolution-codes", onClose, "Lösungsart gespeichert"),
  });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
      className="space-y-3"
    >
      <Field label="Name">
        <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required minLength={2} maxLength={80} autoFocus />
      </Field>
      <Field label="Reihenfolge" hint="Kleinere Zahlen stehen in der Auswahl weiter oben.">
        <Input type="number" min={0} max={10000} value={form.sortOrder} onChange={(e) => setForm({ ...form, sortOrder: e.target.value })} className="w-28" />
      </Field>
      {item ? (
        <label className="flex items-center gap-2">
          <Checkbox checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} /> Aktiv (beim Lösen auswählbar)
        </label>
      ) : null}
      <ErrorNote error={save.error} />
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Abbrechen
        </Button>
        <Button type="submit" variant="primary" disabled={save.isPending}>
          Lösungsart speichern
        </Button>
      </DialogFooter>
    </form>
  );
}

export function ResolutionCodesTab() {
  const qc = useQueryClient();
  const list = useAdminList<CodesDto>("resolution-codes", "/api/v1/admin/resolution-codes");
  const [dialog, setDialog] = React.useState<{ open: boolean; item?: CodeDto }>({ open: false });
  const close = () => setDialog((d) => ({ ...d, open: false }));
  const requirement = useMutation({
    mutationFn: (value: ResolutionRequirement) => apiFetch<CodesDto>("/api/v1/admin/resolution-codes", { method: "PUT", body: { requirement: value } }),
    onSuccess: (data) => {
      qc.setQueryData(["admin", "resolution-codes"], data);
      void qc.invalidateQueries({ queryKey: ["meta"] });
      toast.success("Pflicht beim Lösen gespeichert");
    },
    onError: showError,
  });
  return (
    <div className="space-y-4">
      <Panel
        title="Lösungsarten"
        description="Wie ein Ticket gelöst wurde – für Auswertungen, ähnliche Tickets und die Lösungsmeldung an den Kunden."
        action={
          <Button variant="primary" size="sm" onClick={() => setDialog({ open: true })}>
            <Plus /> Lösungsart anlegen
          </Button>
        }
      >
        <div className="flex flex-wrap items-end gap-3 border-b border-line px-4 py-3">
          <label className="text-[12px] text-ink-2">
            Beim Lösen durch einen Mitarbeiter
            <NativeSelect
              aria-label="Pflicht beim Lösen"
              className="mt-1 w-80 max-w-full"
              value={list.data?.requirement ?? "OFF"}
              disabled={!list.data || requirement.isPending}
              onChange={(e) => requirement.mutate(e.target.value as ResolutionRequirement)}
            >
              {(Object.keys(REQUIREMENT_LABEL) as ResolutionRequirement[]).map((r) => (
                <option key={r} value={r}>
                  {REQUIREMENT_LABEL[r]}
                </option>
              ))}
            </NativeSelect>
          </label>
          <p className="max-w-xl text-[12px] text-ink-3">Fehlt etwas, fragt der ServiceDesk beim Klick auf „Gelöst“ danach. Regeln, das automatische Schließen und „Problem gelöst“ im Kundenportal sind ausgenommen.</p>
        </div>
        <ErrorNote error={list.error} className="m-3" />
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className={headRow}>
              <th className={cn(th, "pl-4")}>Lösungsart</th>
              <th className={cn(th, "text-right")}>Reihenfolge</th>
              <th className={cn(th, "text-right")}>Tickets</th>
              <th className={cn(th, "pl-6")}>Status</th>
              <th className="w-10" />
            </tr>
          </thead>
          <tbody>
            {list.data?.codes.map((c) => (
              <tr key={c.id} className={cn(bodyRow, !c.isActive && "text-ink-3")}>
                <td className="pl-4">{c.name}</td>
                <td className="tnum text-right">{c.sortOrder}</td>
                <td className="tnum text-right">{c._count.tickets}</td>
                <td className="pl-6">{c.isActive ? "Aktiv" : "Abgeschaltet"}</td>
                <td className="pr-2 text-right">
                  <Button variant="ghost" size="icon-sm" onClick={() => setDialog({ open: true, item: c })} aria-label={`${c.name} bearbeiten`}>
                    <Pencil />
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <Dialog open={dialog.open} onOpenChange={(o) => !o && close()}>
          <DialogContent title={dialog.item ? "Lösungsart bearbeiten" : "Lösungsart anlegen"}>
            <CodeForm item={dialog.item} onClose={close} />
          </DialogContent>
        </Dialog>
      </Panel>
    </div>
  );
}

// ───────────────────────────── Lösungsmeldung ─────────────────────────────

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const editorBox = "rounded-lg border border-line-strong bg-surface transition-colors focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25";
const PLACEHOLDER_LABEL: Record<string, string> = { "{{ticket.number}}": "+ Ticketnummer", "{{ticket.subject}}": "+ Betreff", "{{contact.name}}": "+ Ansprechpartner", "{{ticket.resolution}}": "+ Lösung" };
const textOf = (value: string) => value.replace(/<[^>]*>/g, "").trim();

type NoticePatch = { enabled?: boolean; includeResolution?: boolean; bodyHtml?: string | null; bodyHtmlEn?: string | null; surveyDelayHours?: number };

function useUpdateNotice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: NoticePatch) => apiFetch<SolvedNoticeSettingsView>("/api/v1/admin/solved-notice", { method: "PATCH", body: patch }),
    onSuccess: (data) => {
      qc.setQueryData(["solved-notice"], data);
      void qc.invalidateQueries({ queryKey: ["survey-settings"] });
    },
  });
}

/** Vorschau: Platzhalter mit Beispielwerten; die Lösung erscheint wie in der E-Mail als „Lösung: …“. */
function previewHtml(html: string, values: Record<string, string>, includeResolution: boolean, lang: Lang): string {
  const map: Record<string, string> = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, escapeHtml(v)]));
  map["ticket.resolution"] = includeResolution ? `<strong>${lang === "EN" ? "Solution" : "Lösung"}:</strong> ${escapeHtml(values["ticket.resolution"] ?? "")}` : "";
  return html.replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (match, key: string) => map[key] ?? match).replace(/<p>\s*<\/p>/g, "");
}

function NoticeEditor({ settings }: { settings: SolvedNoticeSettingsView }) {
  const confirm = useConfirm();
  const update = useUpdateNotice();
  const editorRef = React.useRef<RichTextEditorHandle>(null);
  const [lang, setLang] = React.useState<Lang>("DE");
  const [editorKey, setEditorKey] = React.useState(0);
  const [texts, setTexts] = React.useState<Record<Lang, string>>({ DE: settings.bodyHtml ?? settings.defaultBodyHtml, EN: settings.bodyHtmlEn ?? "" });
  const [saved, setSaved] = React.useState<Record<Lang, string>>({ DE: settings.bodyHtml ?? "", EN: settings.bodyHtmlEn ?? "" });
  const [delay, setDelay] = React.useState(String(settings.surveyDelayHours));
  const dirty = texts.DE !== saved.DE || texts.EN !== saved.EN;
  const empty = textOf(texts.DE) === "";
  const current = texts[lang];
  const example = lang === "EN" ? settings.exampleEn : settings.example;
  const preview = React.useMemo(() => previewHtml(current, example.values, settings.includeResolution, lang), [current, example, settings.includeResolution, lang]);
  const englishPatch = () => ({ bodyHtmlEn: textOf(texts.EN) ? texts.EN : null });

  const save = () =>
    update.mutate(
      { bodyHtml: texts.DE || null, ...englishPatch() },
      {
        onSuccess: () => {
          setSaved(texts);
          toast.success("Text der Lösungsmeldung gespeichert");
        },
        onError: showError,
      },
    );

  const toggle = async () => {
    const enable = !settings.enabled;
    const ok = await confirm(
      enable
        ? {
            title: "Lösungsmeldung einschalten?",
            description: `Ab sofort erhält der Ansprechpartner eine E-Mail, sobald ein Ticket gelöst ist${settings.includeResolution ? " – mit der erfassten Lösung" : ""}. Hat der Bearbeiter eben selbst geantwortet oder der Kunde im Portal gelöst, entfällt sie.${dirty ? " Der Text im Editor wird dabei gespeichert." : ""}`,
            confirmLabel: "Lösungsmeldung einschalten",
          }
        : { title: "Lösungsmeldung ausschalten?", description: "Beim Lösen geht keine E-Mail mehr an den Kunden (die Zufriedenheitsumfrage bleibt davon unberührt).", confirmLabel: "Ausschalten" },
    );
    if (!ok) return;
    const withText = enable && dirty && !empty;
    update.mutate(withText ? { enabled: true, bodyHtml: texts.DE, ...englishPatch() } : { enabled: enable }, {
      onSuccess: () => {
        if (withText || (enable && !settings.bodyHtml)) setSaved((s) => ({ ...s, DE: texts.DE, ...(withText ? { EN: texts.EN } : {}) }));
        toast.success(enable ? "Lösungsmeldung eingeschaltet" : "Lösungsmeldung ausgeschaltet");
      },
      onError: showError,
    });
  };

  const saveDelay = () => {
    const value = Number(delay);
    if (!Number.isInteger(value) || value < 0 || value > 336) return toast.error("Bitte 0 bis 336 Stunden angeben.");
    update.mutate({ surveyDelayHours: value }, { onSuccess: () => toast.success("Zeitpunkt der Umfrage gespeichert"), onError: showError });
  };

  return (
    <Panel title="Lösungsmeldung" description="Teilt dem Ansprechpartner per E-Mail mit, dass sein Ticket gelöst ist – auf Wunsch mit der Lösung.">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-4 py-3">
        <span className={cn("inline-flex h-5 items-center rounded px-1.5 text-[11px] font-medium", settings.enabled ? "bg-ok-soft text-ok" : "bg-surface-2 text-ink-2")} data-solved-notice-state={settings.enabled ? "on" : "off"}>
          {settings.enabled ? "Eingeschaltet" : "Ausgeschaltet"}
        </span>
        <span className="text-ink-2">{settings.enabled ? "Gelöste Tickets erhalten eine Lösungsmeldung." : "Beim Lösen geht keine E-Mail an den Kunden."}</span>
        <Button size="sm" disabled={update.isPending || (!settings.enabled && empty) || !settings.mailEnabled} onClick={toggle}>
          {settings.enabled ? "Ausschalten" : "Einschalten"}
        </Button>
      </div>
      <ul className="list-disc space-y-0.5 px-4 pt-3 pl-8 text-[12px] text-ink-2">
        <li>Sofort beim Status „Gelöst“ – durch einen Mitarbeiter oder eine Regel. Eine Antwort des Kunden öffnet das Ticket wieder.</li>
        <li>
          Entfällt, wenn der Kunde im Portal selbst „Problem gelöst“ gewählt hat, der Bearbeiter in den letzten 10 Minuten selbst geantwortet hat (z. B. „Senden als Gelöst“), bei rein internen Tickets und bei Tickets aus dem
          Monitoring.
        </li>
        <li>Im Ticket steht die Meldung als Nachricht des Systems.</li>
        {!settings.mailEnabled ? <li>Die E-Mail-Anbindung ist nicht eingerichtet – ohne sie gibt es keine Lösungsmeldung.</li> : null}
      </ul>
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3 px-4 pt-3">
        <label className="flex items-center gap-2">
          <Checkbox
            checked={settings.includeResolution}
            disabled={update.isPending}
            onChange={(e) => update.mutate({ includeResolution: e.target.checked }, { onSuccess: () => toast.success(e.target.checked ? "Die Lösung wird mitgesendet" : "Die Lösung bleibt intern"), onError: showError })}
          />
          Lösung mitsenden (Platzhalter „Lösung“)
        </label>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-[12px] text-ink-2">
            Zufriedenheitsumfrage {settings.surveyEnabled ? "" : "(ausgeschaltet) "}senden
            <span className="mt-1 flex items-center gap-1.5">
              <Input type="number" min={0} max={336} value={delay} onChange={(e) => setDelay(e.target.value)} className="h-8 w-20" aria-label="Verzögerung der Umfrage in Stunden" />
              Stunden nach dem Lösen
            </span>
          </label>
          <Button size="sm" disabled={update.isPending || delay === String(settings.surveyDelayHours)} onClick={saveDelay}>
            Speichern
          </Button>
          <span className="pb-1.5 text-[12px] text-ink-3">0 = sofort. Empfehlung: 24 – so kommen Meldung und Umfrage nicht gleichzeitig.</span>
        </div>
      </div>
      <div className="grid gap-4 px-4 py-3.5 lg:grid-cols-2">
        <div className="min-w-0">
          <LanguageTabs value={lang} onChange={setLang} hasEnglish={textOf(texts.EN) !== ""} label="Sprache der Lösungsmeldung" />
          {lang === "EN" ? (
            <EnglishFallbackNote>
              Optional. Ohne englische Fassung erhalten englischsprachige Ansprechpartner die deutsche Meldung.{" "}
              {textOf(texts.EN) === "" ? (
                <button
                  type="button"
                  className="font-medium text-accent hover:underline"
                  onClick={() => {
                    setTexts((t) => ({ ...t, EN: settings.defaultBodyHtmlEn }));
                    setEditorKey((k) => k + 1);
                  }}
                >
                  Englischen Vorschlag einfügen
                </button>
              ) : null}
            </EnglishFallbackNote>
          ) : null}
          <div className={editorBox}>
            <RichTextEditor
              key={`${lang}-${editorKey}`}
              ref={editorRef}
              ariaLabel={lang === "EN" ? "Text der Lösungsmeldung (englisch)" : "Text der Lösungsmeldung"}
              initialHtml={texts[lang]}
              placeholder={lang === "EN" ? "Hello, we have solved …" : "Guten Tag, wir haben Ihr Anliegen gelöst …"}
              onChange={(value) => setTexts((t) => ({ ...t, [lang]: value }))}
              onSubmit={() => dirty && save()}
              minHeight={140}
              toolbarExtra={
                <span className="ml-1 flex flex-wrap items-center gap-1">
                  {settings.placeholders.map((placeholder) => (
                    <button
                      key={placeholder}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => editorRef.current?.insertHtml(escapeHtml(placeholder))}
                      title={`Platzhalter ${placeholder} an der Schreibmarke einfügen`}
                      className="flex h-7 items-center rounded px-1.5 text-[12px] text-ink-2 hover:bg-black/5 hover:text-ink dark:hover:bg-white/10"
                    >
                      {PLACEHOLDER_LABEL[placeholder] ?? placeholder}
                    </button>
                  ))}
                </span>
              }
            />
          </div>
          <p className="mt-1.5 text-[12px] text-ink-3">Danach folgen automatisch die Grußformel „Mit freundlichen Grüßen – Ihr xperteer Support“ und der Fuß mit den Pflichtangaben; oben steht der Kopf mit Logo. „Ansprechpartner“ ergibt „Frau Schaaf“, wenn die Anrede bekannt ist, sonst Vor- und Nachname. Ist keine Lösung erfasst oder wird sie nicht mitgesendet, entfällt der Absatz mit „Lösung“.</p>
          <div className="mt-3 flex items-center gap-2">
            <Button variant="primary" disabled={!dirty || empty || update.isPending} onClick={save}>
              {update.isPending ? "Wird gespeichert …" : "Text speichern"}
            </Button>
            {dirty ? <span className="text-[12px] text-ink-3">Nicht gespeicherte Änderungen</span> : null}
          </div>
        </div>
        <div className="min-w-0">
          <p className="mb-1 text-[12px] font-medium text-ink-2">Vorschau mit Beispielwerten</p>
          <div className="rounded-lg border border-dashed border-line-strong px-3 py-2.5">
            <p className="mb-2 border-b border-line pb-2 text-[12px] text-ink-2">
              <span className="text-ink-3">Betreff:</span> {lang === "EN" && textOf(texts.EN) === "" ? settings.example.subject : example.subject}
            </p>
            {textOf(current) === "" ? (
              <p className="text-ink-3">{lang === "EN" ? "Keine englische Fassung – englischsprachige Ansprechpartner erhalten die deutsche Meldung." : "Kein Text."}</p>
            ) : (
              <RichTextPreview html={preview} ariaLabel="Vorschau der Lösungsmeldung" />
            )}
          </div>
        </div>
      </div>
    </Panel>
  );
}

/** Verwaltung → E-Mail → „Lösungsmeldung“ (Berechtigung `survey.manage`). */
export function SolvedNoticePanel() {
  const settings = useQuery({ queryKey: ["solved-notice"], queryFn: () => apiFetch<SolvedNoticeSettingsView>("/api/v1/admin/solved-notice") });
  if (settings.error) return <ErrorNote error={settings.error} />;
  if (!settings.data) return <Skeleton className="h-40" />;
  return <NoticeEditor settings={settings.data} />;
}
