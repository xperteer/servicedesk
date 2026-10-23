"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import * as React from "react";
import { toast } from "sonner";
import { RichTextEditor, RichTextPreview, type RichTextEditorHandle } from "@/components/common/editor";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Input } from "@/components/ui/input";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import { apiFetch } from "@/lib/client/api";
import { showError } from "@/lib/client/queries";
import { useSurveySettings, type SurveySettingsDto } from "@/lib/client/reports";
import { cn } from "@/lib/utils";
import { Panel } from "./shared";

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const editorBox = "rounded-lg border border-line-strong bg-surface transition-colors focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25";
const PLACEHOLDER_LABEL: Record<string, string> = { "{{ticket.number}}": "+ Ticketnummer", "{{ticket.subject}}": "+ Betreff", "{{contact.name}}": "+ Ansprechpartner" };

function useUpdateSurvey() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: { enabled?: boolean; intervalDays?: number; bodyHtml?: string | null }) => apiFetch<SurveySettingsDto>("/api/v1/admin/survey", { method: "PATCH", body: patch }),
    onSuccess: (data) => qc.setQueryData(["survey-settings"], data),
  });
}

function SurveyEditor({ settings }: { settings: SurveySettingsDto }) {
  const confirm = useConfirm();
  const update = useUpdateSurvey();
  const editorRef = React.useRef<RichTextEditorHandle>(null);
  const [html, setHtml] = React.useState(settings.bodyHtml ?? settings.defaultBodyHtml);
  const [saved, setSaved] = React.useState(settings.bodyHtml ?? "");
  const [days, setDays] = React.useState(String(settings.intervalDays));
  const dirty = html !== saved;
  const empty = html.replace(/<[^>]*>/g, "").trim() === "";
  const preview = React.useMemo(() => {
    const values: Record<string, string> = Object.fromEntries(Object.entries(settings.example.values).map(([key, value]) => [key, escapeHtml(value)]));
    return html.replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (match, key: string) => values[key] ?? match) + settings.example.footerHtml;
  }, [html, settings.example]);

  const save = () =>
    update.mutate(
      { bodyHtml: html || null },
      {
        onSuccess: () => {
          setSaved(html);
          toast.success("Text der Zufriedenheitsumfrage gespeichert");
        },
      },
    );

  const saveDays = () => {
    const value = Number(days);
    if (!Number.isInteger(value) || value < 1 || value > 365) return toast.error("Bitte 1 bis 365 Tage angeben.");
    update.mutate({ intervalDays: value }, { onSuccess: () => toast.success("Abstand gespeichert"), onError: showError });
  };

  const toggle = async () => {
    const enable = !settings.enabled;
    const ok = await confirm(
      enable
        ? {
            title: "Zufriedenheitsumfrage einschalten?",
            description: `Ab sofort erhält der Ansprechpartner eines gelösten Tickets eine kurze Umfrage per E-Mail – höchstens eine je Ansprechpartner in ${settings.intervalDays} Tagen. Im Kundenportal erscheint sie nach „Problem gelöst“.${dirty ? " Der Text im Editor wird dabei gespeichert." : ""}`,
            confirmLabel: "Umfrage einschalten",
          }
        : { title: "Zufriedenheitsumfrage ausschalten?", description: "Es gehen keine neuen Umfragen mehr hinaus. Bereits gesendete Links bleiben bis zu ihrem Ablauf gültig.", confirmLabel: "Umfrage ausschalten" },
    );
    if (!ok) return;
    const withText = enable && dirty && !empty;
    update.mutate(withText ? { enabled: true, bodyHtml: html } : { enabled: enable }, {
      onSuccess: () => {
        if (withText || (enable && !settings.bodyHtml)) setSaved(html);
        toast.success(enable ? "Zufriedenheitsumfrage eingeschaltet" : "Zufriedenheitsumfrage ausgeschaltet");
      },
      onError: showError,
    });
  };

  return (
    <Panel title="Zufriedenheitsumfrage" description="Fragt den Ansprechpartner nach dem Lösen eines Tickets mit einem Klick nach seiner Zufriedenheit (😊 / 😐 / ☹️).">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-4 py-3">
        <span className={cn("inline-flex h-5 items-center rounded px-1.5 text-[11px] font-medium", settings.enabled ? "bg-ok-soft text-ok" : "bg-surface-2 text-ink-2")} data-survey-state={settings.enabled ? "on" : "off"}>
          {settings.enabled ? "Eingeschaltet" : "Ausgeschaltet"}
        </span>
        <span className="text-ink-2">{settings.enabled ? "Gelöste Tickets erhalten eine Umfrage." : "Es werden keine Umfragen gesendet."}</span>
        <Button size="sm" disabled={update.isPending || (!settings.enabled && empty)} onClick={toggle}>
          {settings.enabled ? "Ausschalten" : "Einschalten"}
        </Button>
      </div>
      <ul className="list-disc space-y-0.5 px-4 pt-3 pl-8 text-[12px] text-ink-2">
        <li>Beim Status „Gelöst“ – egal ob durch einen Mitarbeiter, eine Regel oder den Kunden im Portal; höchstens eine Umfrage je Ticket.</li>
        <li>Nur an den aktiven Ansprechpartner des Tickets mit E-Mail-Adresse; nicht für rein interne Tickets, nicht im Papierkorb und nicht für Kunden mit „Keine Zufriedenheitsumfragen“.</li>
        <li>
          Der Link gilt {settings.validDays} Tage. Ein Klick speichert noch nichts (E-Mail-Programme rufen Links vorab auf) – erst „Bewertung senden“. Die Bewertung lässt sich {settings.changeDays} Tage lang ändern.
        </li>
        <li>Im Ticket stehen „Zufriedenheitsumfrage gesendet“ und die Bewertung (nur intern). Bei „Unzufrieden“ erhält der Bearbeiter eine Benachrichtigung.</li>
        {!settings.mailEnabled ? <li>Die E-Mail-Anbindung ist nicht eingerichtet: Es gibt nur die Umfrage im Kundenportal.</li> : null}
      </ul>
      <div className="flex flex-wrap items-end gap-2 px-4 pt-3">
        <label className="text-[12px] text-ink-2">
          Höchstens eine Umfrage je Ansprechpartner in
          <span className="mt-1 flex items-center gap-1.5">
            <Input type="number" min={1} max={365} value={days} onChange={(e) => setDays(e.target.value)} className="h-8 w-20" aria-label="Abstand in Tagen" />
            Tagen
          </span>
        </label>
        <Button size="sm" disabled={update.isPending || days === String(settings.intervalDays)} onClick={saveDays}>
          Abstand speichern
        </Button>
      </div>
      <div className="grid gap-4 px-4 py-3.5 lg:grid-cols-2">
        <div className="min-w-0">
          <div className={editorBox}>
            <RichTextEditor
              ref={editorRef}
              ariaLabel="Text der Zufriedenheitsumfrage"
              initialHtml={settings.bodyHtml ?? settings.defaultBodyHtml}
              placeholder="Guten Tag, wie zufrieden sind Sie …"
              onChange={setHtml}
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
          <p className="mt-1.5 text-[12px] text-ink-3">Einleitung der E-Mail. Darunter folgen automatisch die drei Bewertungslinks und der Hinweis „automatisch gesendet“, danach die Signatur des Postfachs (im Namen des Bearbeiters).</p>
          {!settings.bodyHtml ? <p className="mt-1 text-[12px] text-ink-3">Im Editor steht ein Vorschlag. Er wird mit „Text speichern“ oder beim Einschalten übernommen.</p> : null}
          <ErrorNote error={update.error} className="mt-2" />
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
              <span className="text-ink-3">Betreff:</span> {settings.example.subject}
            </p>
            {empty ? <p className="text-ink-3">Kein Text.</p> : <RichTextPreview html={preview} ariaLabel="Vorschau der Zufriedenheitsumfrage" />}
          </div>
          <p className="mt-3 text-[12px] text-ink-3">
            Ausgenommene Kunden ({settings.excludedOrganizations.length}):{" "}
            {settings.excludedOrganizations.length
              ? settings.excludedOrganizations.map((o, i) => (
                  <React.Fragment key={o.id}>
                    {i ? ", " : ""}
                    <Link href={`/customers/${o.id}`} className="text-accent hover:underline">
                      {o.name}
                    </Link>
                  </React.Fragment>
                ))
              : "keine"}
            . Festlegen auf der Kundenseite unter „Bearbeiten“ → „Keine Zufriedenheitsumfragen“.
          </p>
        </div>
      </div>
    </Panel>
  );
}

/** Verwaltung → E-Mail → „Zufriedenheitsumfrage“ (nur Administratoren, Berechtigung `survey.manage`). */
export function SurveyPanel() {
  const settings = useSurveySettings();
  if (settings.error) return <ErrorNote error={settings.error} />;
  if (!settings.data) return <Skeleton className="h-40" />;
  return <SurveyEditor settings={settings.data} />;
}
