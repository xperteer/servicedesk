"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Check, Minus, Pencil, Plus, Trash2, X } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { toast } from "sonner";
import { RichTextEditor, RichTextPreview, type RichTextEditorHandle } from "@/components/common/editor";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Checkbox, Field, Input, Label } from "@/components/ui/input";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/overlays";
import { apiFetch } from "@/lib/client/api";
import {
  invalidateReplyTemplates,
  useAdminReplyTemplates,
  useMailSettings,
  useMailStatus,
  useUpdateMailSettings,
  type MailSettingsDto,
  type MailStatusDto,
  type MailTestResultDto,
  type ReplyTemplateDto,
  type ReplyTemplatePatch,
} from "@/lib/client/mail";
import { showError, useCan, useMeta } from "@/lib/client/queries";
import { formatDateTime, formatRelative } from "@/lib/format";
import type { Lang } from "@/lib/language";
import { fillSignaturePlaceholders, SIGNATURE_PLACEHOLDER_LABEL, type SIGNATURE_PLACEHOLDERS } from "@/lib/signature-placeholders";
import { cn } from "@/lib/utils";
import { ForwardTargetsPanel } from "./forward-targets-admin";
import { EnglishFallbackNote, LanguageTabs } from "./language-tabs";
import { ReplyGreetingPanel } from "./greeting-admin";
import { SolvedNoticePanel } from "./resolution-admin";
import { SurveyPanel } from "./survey-admin";
import { bodyRow, headRow, Panel, th } from "./shared";

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const editorBox = "rounded-lg border border-line-strong bg-surface transition-colors focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25";

/** Reiner Text einer Vorlage für die Übersicht. Das HTML wird dafür nur zerlegt, nie in die Seite geschrieben. */
function excerpt(html: string): string {
  if (typeof DOMParser === "undefined") return "";
  // Blockgrenzen als Leerzeichen erhalten („Guten Tag, damit …“ statt „Guten Tag,damit …“).
  const spaced = html.replace(/<\/(p|div|li|blockquote|pre|tr|h[1-6])>|<br\s*\/?>/gi, "$& ");
  return (new DOMParser().parseFromString(spaced, "text/html").body.textContent ?? "").replace(/\s+/g, " ").trim();
}

// ───────────────────────────── Nicht eingerichtet ─────────────────────────────

function NotConfigured() {
  return (
    <Panel title="E-Mail-Anbindung" description="Die Anbindung an ein Support-Postfach in Microsoft 365 ist nicht eingerichtet.">
      <div className="max-w-3xl space-y-2 px-4 py-3.5 text-ink-2">
        <p>Solange kein Postfach eingestellt ist, ruft der ServiceDesk keine E-Mails ab und sendet keine: Öffentliche Antworten werden nur im Ticket dokumentiert.</p>
        <p>
          Eingerichtet wird die Anbindung bei der Installation, nicht in dieser Oberfläche: Die Adresse des Postfachs wird als Einstellung <code className="rounded bg-surface-2 px-1 font-mono text-[12px]">MAIL_MAILBOX</code> hinterlegt, und die
          App-Registrierung erhält in Exchange Online Zugriff auf genau dieses Postfach. Die Schritte stehen in der Betriebsdokumentation <code className="rounded bg-surface-2 px-1 font-mono text-[12px]">docs/MAIL.md</code>, Abschnitte 2 bis 5.
        </p>
        <p>Sobald das Postfach eingestellt ist, erscheinen hier sein Zustand, der Verbindungstest und die Signatur.</p>
      </div>
    </Panel>
  );
}

// ───────────────────────────── Postfach ─────────────────────────────

function TestResult({ result, at }: { result: MailTestResultDto; at: Date }) {
  return (
    <div role="status" aria-label="Ergebnis des Verbindungstests" className="border-t border-line px-4 py-3">
      <p className={cn("font-medium", result.ok ? "text-ok" : "text-danger")}>
        {result.ok ? "Verbindungstest bestanden" : "Verbindungstest fehlgeschlagen"} <span className="font-normal text-ink-3">· {formatDateTime(at)}</span>
      </p>
      <ol className="mt-2 space-y-1.5">
        {result.steps.map((step) => (
          <li key={step.step} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-1.5" data-step={step.step} data-ok={String(step.ok)}>
            {step.ok === true ? <Check className="mt-0.5 size-4 text-ok" aria-hidden /> : step.ok === false ? <X className="mt-0.5 size-4 text-danger" aria-hidden /> : <Minus className="mt-0.5 size-4 text-ink-3" aria-hidden />}
            <span className="min-w-0 wrap-anywhere">
              <span className="font-medium">{step.step}</span>
              <span className="text-ink-3"> – {step.ok === true ? "in Ordnung" : step.ok === false ? "fehlgeschlagen" : "nicht prüfbar"}</span>
              <span className="block text-[12px] text-ink-2">{step.message}</span>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function DisplayNameForm({ settings }: { settings: MailSettingsDto }) {
  const id = React.useId();
  const [name, setName] = React.useState(settings.displayName ?? "");
  const update = useUpdateMailSettings();
  const dirty = name.trim() !== (settings.displayName ?? "");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        update.mutate({ displayName: name.trim() || null }, { onSuccess: () => toast.success("Anzeigename gespeichert") });
      }}
    >
      <Label htmlFor={id}>Anzeigename</Label>
      <div className="flex flex-wrap gap-2">
        <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="z. B. xperteer Support" className="min-w-0 flex-[1_1_14rem] sm:max-w-md" />
        <Button type="submit" disabled={!dirty || update.isPending}>
          Anzeigename speichern
        </Button>
      </div>
      {update.error ? <p className="mt-1 text-[12px] text-danger">{update.error.message}</p> : <p className="mt-1 text-[12px] text-ink-3">Bezeichnung des Postfachs im ServiceDesk. Den Absendernamen der E-Mails bestimmt Exchange.</p>}
    </form>
  );
}

function MailboxPanel({ settings, status }: { settings: MailSettingsDto; status: MailStatusDto | undefined }) {
  const confirm = useConfirm();
  const qc = useQueryClient();
  const update = useUpdateMailSettings();
  const [tested, setTested] = React.useState<{ result: MailTestResultDto; at: Date } | null>(null);
  const test = useMutation({
    mutationFn: () => apiFetch<MailTestResultDto>("/api/v1/mail/test", { method: "POST" }),
    onSuccess: (result) => {
      setTested({ result, at: new Date() });
      void qc.invalidateQueries({ queryKey: ["mail", "status"] });
    },
  });
  const mailbox = status?.mailbox ?? null;
  const counts = status?.counts;

  const toggle = async () => {
    const pause = settings.isActive;
    const ok = await confirm(
      pause
        ? {
            title: "E-Mail-Anbindung pausieren?",
            description: "Solange die Anbindung pausiert ist, werden keine E-Mails abgerufen und keine gesendet. Vorgemerkte E-Mails bleiben liegen; öffentliche Antworten lassen sich nur dokumentieren.",
            confirmLabel: "Anbindung pausieren",
          }
        : {
            title: "E-Mail-Anbindung fortsetzen?",
            description: "Der Abruf holt nach, was inzwischen im Posteingang eingegangen ist, und wartende E-Mails werden gesendet.",
            confirmLabel: "Anbindung fortsetzen",
          },
    );
    if (!ok) return;
    update.mutate({ isActive: !pause }, { onSuccess: () => toast.success(pause ? "E-Mail-Anbindung pausiert" : "E-Mail-Anbindung fortgesetzt"), onError: showError });
  };

  return (
    <Panel
      title="Postfach"
      description="Eingehende E-Mails dieses Postfachs werden zu Tickets; öffentliche Antworten werden darüber gesendet."
      action={
        <Button variant="primary" size="sm" disabled={test.isPending} onClick={() => test.mutate()}>
          {test.isPending ? "Verbindung wird getestet …" : "Verbindung testen"}
        </Button>
      }
    >
      <dl className="grid gap-x-6 gap-y-2.5 px-4 py-3.5 sm:grid-cols-[10rem_minmax(0,1fr)] [&_dt]:text-[12px] [&_dt]:text-ink-3 sm:[&_dt]:pt-0.5">
        <dt>Adresse</dt>
        <dd className="flex flex-wrap items-center gap-2">
          <span className="font-medium wrap-anywhere">{settings.address}</span>
          <span className={cn("inline-flex h-5 items-center rounded px-1.5 text-[11px] font-medium", settings.isActive ? "bg-ok-soft text-ok" : "bg-surface-2 text-ink-2")}>{settings.isActive ? "Aktiv" : "Pausiert"}</span>
        </dd>
        <dt>Abruf und Versand</dt>
        <dd className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="text-ink-2">{settings.isActive ? "E-Mails werden abgerufen und gesendet." : "Pausiert: Es wird nichts abgerufen und nichts gesendet."}</span>
          <Button size="sm" disabled={update.isPending} onClick={toggle}>
            {settings.isActive ? "Anbindung pausieren" : "Anbindung fortsetzen"}
          </Button>
        </dd>
        <dt>Verlauf in Antworten</dt>
        <dd className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="text-ink-2" data-testid="mail-quote-history">
            {settings.quoteHistory ? "Unter jeder Antwort steht der bisherige öffentliche Verlauf als Zitat (höchstens 5 Nachrichten, ohne interne Notizen)." : "Antworten enthalten nur die neue Nachricht."}
          </span>
          <Button
            size="sm"
            disabled={update.isPending}
            onClick={() => update.mutate({ quoteHistory: !settings.quoteHistory }, { onSuccess: () => toast.success(settings.quoteHistory ? "Verlauf in Antworten ausgeschaltet" : "Verlauf in Antworten eingeschaltet"), onError: showError })}
          >
            {settings.quoteHistory ? "Verlauf weglassen" : "Verlauf anhängen"}
          </Button>
        </dd>
        <dt>Letzter Abruf</dt>
        <dd className="text-ink-2">{mailbox?.lastSyncAt ? `${formatDateTime(mailbox.lastSyncAt)} (${formatRelative(mailbox.lastSyncAt)})` : "Noch kein vollständiger Abruf."}</dd>
        <dt>Letzter Fehler</dt>
        <dd className="wrap-anywhere">
          {mailbox?.lastSyncError ? (
            <span className="text-danger">
              {mailbox.lastSyncError} <span className="text-ink-3">({formatDateTime(mailbox.lastSyncErrorAt)})</span>
            </span>
          ) : (
            <span className="text-ink-2">Keiner – der letzte Abruf war fehlerfrei.</span>
          )}
        </dd>
        <dt>Übernahme ab</dt>
        <dd className="text-ink-2">{settings.syncFromAt ? `${formatDateTime(settings.syncFromAt)} – ältere E-Mails des Postfachs werden nie übernommen.` : "Wird beim ersten Abruf festgelegt."}</dd>
        {counts ? (
          <>
            <dt>Zu bearbeiten</dt>
            <dd className="flex flex-wrap gap-x-4 gap-y-1">
              <Link href="/mail?tab=unassigned" className="text-accent hover:underline">
                {counts.unassigned} nicht zugeordnet
              </Link>
              <Link href="/mail?tab=failed" className="text-accent hover:underline">
                {counts.failedInbound} nicht verarbeitet
              </Link>
              <Link href="/mail?tab=outbox" className="text-accent hover:underline">
                {counts.failedOutbound} nicht gesendet
              </Link>
              <Link href="/mail?tab=outbox&status=QUEUED" className="text-accent hover:underline">
                {counts.queuedOutbound} warten auf Versand
              </Link>
            </dd>
          </>
        ) : null}
      </dl>
      <div className="border-t border-line px-4 py-3.5">
        <DisplayNameForm key={settings.displayName ?? ""} settings={settings} />
      </div>
      <ErrorNote error={test.error} className="mx-4 mb-3" />
      {tested ? <TestResult result={tested.result} at={tested.at} /> : null}
    </Panel>
  );
}

// ───────────────────────────── Signatur ─────────────────────────────

type ByLang = Record<Lang, string>;

/** Vorlage im Aufbau der xperteer-Signatur: Gruß, Name und Position, Logo, Anschrift und Kontakt, darunter die Pflichtangaben. */
const COMPANY_LINES =
  "<p>xperteer GmbH | Sitz: Wegberg | Geschäftsführer: Dipl.-Wirt.-Inf. Sebastian Jackels<br>Handelsregister: Amtsgericht Mönchengladbach, HRB 23231 | USt-IdNr.: DE453297289</p>" +
  "<p><strong>Rechtlicher Hinweis:</strong> Diese E-Mail und alle Anhänge sind vertraulich und ausschließlich für den vorgesehenen Empfänger bestimmt. Falls Sie diese E-Mail irrtümlich erhalten haben, informieren Sie uns bitte und löschen Sie diese Nachricht umgehend.</p>" +
  "<p><strong>Legal Notice:</strong> This email and any attachments are confidential and intended solely for the designated recipient. Any unauthorized dissemination, distribution, or copying of this email is strictly prohibited. If you have received this email in error, please notify us immediately and delete this message.</p>";
const signatureTemplate = (closing: string) =>
  `<p>${closing}</p><p><strong>{{agent.name}}</strong><br>{{agent.title}} | xperteer GmbH</p><p>{{logo}}</p>` +
  `<p>Am Sportplatz 24, 41844 Wegberg<br>{{agent.contact}}<br><a href="https://www.xperteer.com">www.xperteer.com</a></p><p>---</p>${COMPANY_LINES}`;
const SIGNATURE_TEMPLATE: ByLang = { DE: signatureTemplate("Mit freundlichen Grüßen"), EN: signatureTemplate("Kind regards") };

function SignaturePanel({ settings }: { settings: MailSettingsDto }) {
  const me = useMeta().data?.me;
  const update = useUpdateMailSettings();
  const editorRef = React.useRef<RichTextEditorHandle>(null);
  const [lang, setLang] = React.useState<Lang>("DE");
  const stored: ByLang = { DE: settings.signatureHtml ?? "", EN: settings.signatureHtmlEn ?? "" };
  const [html, setHtml] = React.useState<ByLang>(stored);
  const [saved, setSaved] = React.useState<ByLang>(stored);
  const dirty = html.DE !== saved.DE || html.EN !== saved.EN;
  const current = html[lang];
  // Vorschau mit den Angaben des angemeldeten Benutzers – wie der Server sie beim Senden einsetzt.
  const preview = React.useMemo(
    () => fillSignaturePlaceholders(current, settings.signatureAgent ?? { name: me?.name ?? "", email: me?.email ?? "" }, "<em>[Logo]</em>"),
    [current, settings.signatureAgent, me?.name, me?.email],
  );

  const save = () =>
    update.mutate(
      { signatureHtml: html.DE || null, signatureHtmlEn: html.EN || null },
      {
        onSuccess: () => {
          setSaved(html);
          toast.success(html.DE || html.EN ? "Signatur gespeichert" : "Signatur entfernt");
        },
      },
    );

  return (
    <Panel title="Signatur" description="Steht unter jeder per E-Mail gesendeten Antwort – in der Sprache des Empfängers. Im Ticket bleibt die Antwort ohne Signatur gespeichert.">
      <div className="grid gap-4 px-4 py-3.5 lg:grid-cols-2">
        <div className="min-w-0">
          <LanguageTabs value={lang} onChange={setLang} hasEnglish={Boolean(html.EN.replace(/<[^>]*>/g, "").trim())} label="Sprache der Signatur" />
          {lang === "EN" ? <EnglishFallbackNote>Optional. Ohne englische Fassung erhalten englischsprachige Empfänger die deutsche Signatur.</EnglishFallbackNote> : null}
          <div className={editorBox}>
            <RichTextEditor
              key={lang}
              ref={editorRef}
              ariaLabel={lang === "EN" ? "Signatur (englisch)" : "Signatur"}
              initialHtml={html[lang]}
              placeholder={lang === "EN" ? "Kind regards …" : "Mit freundlichen Grüßen …"}
              onChange={(value) => setHtml((h) => ({ ...h, [lang]: value }))}
              onSubmit={() => dirty && save()}
              minHeight={120}
              toolbarExtra={
                <span className="ml-1 flex items-center gap-1">
                  {settings.placeholders.map((placeholder) => (
                    <button
                      key={placeholder}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => editorRef.current?.insertHtml(escapeHtml(placeholder))}
                      title={`Platzhalter ${placeholder} an der Schreibmarke einfügen`}
                      className="flex h-7 items-center rounded px-1.5 text-[12px] text-ink-2 hover:bg-black/5 hover:text-ink dark:hover:bg-white/10"
                    >
                      + {SIGNATURE_PLACEHOLDER_LABEL[placeholder as (typeof SIGNATURE_PLACEHOLDERS)[number]] ?? placeholder}
                    </button>
                  ))}
                </span>
              }
            />
          </div>
          <p className="mt-1.5 text-[12px] text-ink-3">
            Platzhalter stehen für den Mitarbeiter, der die Antwort schreibt: Name, Position, Telefon und Mobil aus seinem Benutzerprofil (Verwaltung → Benutzer); „Kontaktzeile“ fasst Telefon, Mobil und E-Mail-Adresse zusammen.
            Fehlt einem Mitarbeiter eine Angabe, entfällt die Stelle ohne Lücke. „Logo“ setzt das xperteer-Logo ein. Alles unter einer Zeile nur aus <code className="rounded bg-surface-2 px-1 font-mono">---</code> erscheint
            klein und grau (Pflichtangaben, rechtlicher Hinweis). Schrift, Farben und Logo erhält die Signatur beim Versand; im Ticket bleibt sie schlichter Text.
          </p>
          <button type="button" className="mt-1 text-[12px] font-medium text-accent-ink hover:underline" onClick={() => editorRef.current?.setHtml(SIGNATURE_TEMPLATE[lang])} data-testid="signature-template">
            xperteer-Vorlage einsetzen (ersetzt den Text oben)
          </button>
          <ErrorNote error={update.error} className="mt-2" />
          <div className="mt-3 flex items-center gap-2">
            <Button variant="primary" disabled={!dirty || update.isPending} onClick={save}>
              {update.isPending ? "Wird gespeichert …" : "Signatur speichern"}
            </Button>
            {dirty ? <span className="text-[12px] text-ink-3">Nicht gespeicherte Änderungen</span> : null}
          </div>
        </div>
        <div className="min-w-0">
          <p className="mb-1 text-[12px] font-medium text-ink-2">
            Vorschau mit Ihren Angaben{me ? ` (${me.name})` : ""}
            {lang === "EN" ? " – englisch" : ""}
          </p>
          <div className="min-h-[7.5rem] rounded-lg border border-dashed border-line-strong px-3 py-2.5">
            {preview ? (
              <RichTextPreview html={preview} ariaLabel="Vorschau der Signatur" />
            ) : (
              <p className="text-ink-3">{lang === "EN" && html.DE ? "Keine englische Fassung – englischsprachige Empfänger erhalten die deutsche Signatur." : "Keine Signatur – E-Mails enden mit dem Text der Antwort."}</p>
            )}
          </div>
        </div>
      </div>
    </Panel>
  );
}

// ───────────────────────────── Eingangsbestätigung ─────────────────────────────

const ACK_PLACEHOLDER_LABEL: Record<string, string> = {
  "{{ticket.number}}": "+ Ticketnummer",
  "{{ticket.subject}}": "+ Betreff",
  "{{contact.name}}": "+ Ansprechpartner",
  "{{sla.firstResponse}}": "+ Antwortzeit (SLA)",
  "{{sla.businessHours}}": "+ Geschäftszeiten",
};

const textOf = (html: string) => html.replace(/<[^>]*>/g, "").trim();

function AcknowledgementPanel({ settings }: { settings: MailSettingsDto }) {
  const ack = settings.acknowledgement;
  const confirm = useConfirm();
  const update = useUpdateMailSettings();
  const editorRef = React.useRef<RichTextEditorHandle>(null);
  const [lang, setLang] = React.useState<Lang>("DE");
  const [editorKey, setEditorKey] = React.useState(0);
  // Noch kein deutscher Text gespeichert: Der Vorschlag steht im Editor und wird beim Speichern bzw. Einschalten übernommen.
  // Die englische Fassung ist optional und beginnt leer (Vorschlag auf Knopfdruck).
  const [html, setHtml] = React.useState<ByLang>({ DE: ack.bodyHtml ?? ack.defaultBodyHtml, EN: ack.bodyHtmlEn ?? "" });
  const [saved, setSaved] = React.useState<ByLang>({ DE: ack.bodyHtml ?? "", EN: ack.bodyHtmlEn ?? "" });
  const dirty = html.DE !== saved.DE || html.EN !== saved.EN;
  const empty = textOf(html.DE) === "";
  const current = html[lang];
  const example = lang === "EN" ? ack.exampleEn : ack.example;
  const preview = React.useMemo(() => {
    const values: Record<string, string> = Object.fromEntries(Object.entries(example.values).map(([key, value]) => [key, escapeHtml(value)]));
    // Vorschau mit SLA: Der Abschnitt {{#sla}} … {{/sla}} erscheint (ohne Marken).
    return current.replace(/\{\{\s*[#/]sla\s*\}\}/g, "").replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (match, key: string) => values[key] ?? match);
  }, [current, example.values]);

  const save = () =>
    update.mutate(
      { acknowledgementHtml: html.DE || null, acknowledgementHtmlEn: textOf(html.EN) ? html.EN : null },
      {
        onSuccess: (result) => {
          // Vergleichsstand ist der Editor-Inhalt (der Server gibt dasselbe bereinigt und ggf. anders formatiert zurück).
          setSaved({ DE: result.acknowledgement.bodyHtml ? html.DE : "", EN: result.acknowledgement.bodyHtmlEn ? html.EN : "" });
          toast.success(result.acknowledgement.bodyHtml ? "Text der Eingangsbestätigung gespeichert" : "Text der Eingangsbestätigung entfernt");
        },
      },
    );

  const toggle = async () => {
    const enable = !ack.enabled;
    const ok = await confirm(
      enable
        ? {
            title: "Eingangsbestätigung einschalten?",
            description: `Ab sofort erhält jeder Absender, aus dessen E-Mail ein neues Ticket entsteht, automatisch diese E-Mail – höchstens eine je Adresse in ${ack.intervalMinutes} Minuten.${dirty ? " Der Text im Editor wird dabei gespeichert." : ""}`,
            confirmLabel: "Eingangsbestätigung einschalten",
          }
        : {
            title: "Eingangsbestätigung ausschalten?",
            description: "Neue Tickets aus E-Mails werden dann nicht mehr automatisch bestätigt. Der Text bleibt gespeichert.",
            confirmLabel: "Eingangsbestätigung ausschalten",
          },
    );
    if (!ok) return;
    const withText = enable && dirty;
    update.mutate(withText ? { acknowledgementEnabled: true, acknowledgementHtml: html.DE, acknowledgementHtmlEn: textOf(html.EN) ? html.EN : null } : { acknowledgementEnabled: enable }, {
      onSuccess: () => {
        if (withText) setSaved(html);
        toast.success(enable ? "Eingangsbestätigung eingeschaltet" : "Eingangsbestätigung ausgeschaltet");
      },
      onError: showError,
    });
  };

  return (
    <Panel title="Eingangsbestätigung" description="Bestätigt dem Absender automatisch den Eingang, wenn aus seiner E-Mail ein neues Ticket entsteht – in seiner Sprache, falls eine englische Fassung hinterlegt ist.">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-4 py-3">
        <span className={cn("inline-flex h-5 items-center rounded px-1.5 text-[11px] font-medium", ack.enabled ? "bg-ok-soft text-ok" : "bg-surface-2 text-ink-2")}>{ack.enabled ? "Eingeschaltet" : "Ausgeschaltet"}</span>
        <span className="text-ink-2">{ack.enabled ? "Neue Tickets aus E-Mails werden automatisch bestätigt." : "Absender erhalten keine automatische Bestätigung."}</span>
        <Button size="sm" disabled={update.isPending || (!ack.enabled && empty)} onClick={toggle} title={!ack.enabled && empty ? "Zuerst einen Text eingeben" : undefined}>
          {ack.enabled ? "Ausschalten" : "Einschalten"}
        </Button>
      </div>
      <div className="border-b border-line px-4 py-2.5">
        <label className="flex items-start gap-2">
          <Checkbox
            className="mt-0.5"
            checked={ack.staffForwards}
            disabled={update.isPending}
            onChange={(e) => {
              const enable = e.target.checked;
              update.mutate({ acknowledgeStaffForwards: enable }, { onSuccess: () => toast.success(enable ? "Bestätigung auch bei Weiterleitungen von Mitarbeitern" : "Keine Bestätigung bei Weiterleitungen von Mitarbeitern"), onError: showError });
            }}
          />
          <span>
            Auch bei von Mitarbeitern weitergeleiteten E-Mails senden
            <span className="block text-[12px] text-ink-3">Leitet ein Mitarbeiter die E-Mail eines Kunden an das Support-Postfach weiter, erhält dann der ursprüngliche Absender die Bestätigung. Standard: aus – der Kunde hat nicht an den Support geschrieben.</span>
          </span>
        </label>
      </div>
      <ul className="list-disc space-y-0.5 px-4 pt-3 pl-8 text-[12px] text-ink-2">
        <li>Nur für neue Tickets aus E-Mails von Absendern, die einem Kunden zugeordnet sind – nicht für Antworten auf bestehende Tickets, nicht für „Nicht zugeordnet“ und nie für automatische Nachrichten.</li>
        <li>Höchstens eine Bestätigung je E-Mail-Adresse in {ack.intervalMinutes} Minuten (Schutz vor E-Mail-Schleifen).</li>
        <li>Im Ticket steht sie als „Eingangsbestätigung“. Sie zählt nicht als erste Antwort; Status und SLA-Fristen bleiben unverändert.</li>
        <li>Sprache: die des Ansprechpartners (sonst die Standardsprache des Kunden). Englisch nur mit englischer Fassung – sonst geht die deutsche hinaus, mit „AW:“ im Betreff.</li>
      </ul>
      <div className="grid gap-4 px-4 py-3.5 lg:grid-cols-2">
        <div className="min-w-0">
          <LanguageTabs value={lang} onChange={setLang} hasEnglish={textOf(html.EN) !== ""} label="Sprache der Eingangsbestätigung" />
          {lang === "EN" ? (
            <EnglishFallbackNote>
              Optional. Ohne englische Fassung erhalten englischsprachige Absender die deutsche Bestätigung.{" "}
              {textOf(html.EN) === "" ? (
                <button
                  type="button"
                  className="font-medium text-accent hover:underline"
                  onClick={() => {
                    setHtml((h) => ({ ...h, EN: ack.defaultBodyHtmlEn }));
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
              ariaLabel={lang === "EN" ? "Text der Eingangsbestätigung (englisch)" : "Text der Eingangsbestätigung"}
              initialHtml={html[lang]}
              placeholder={lang === "EN" ? "Hello, thank you for your message …" : "Guten Tag, vielen Dank für Ihre Nachricht …"}
              onChange={(value) => setHtml((h) => ({ ...h, [lang]: value }))}
              onSubmit={() => dirty && !empty && save()}
              minHeight={160}
              toolbarExtra={
                <span className="ml-1 flex flex-wrap items-center gap-1">
                  {ack.placeholders.map((placeholder) => (
                    <button
                      key={placeholder}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => editorRef.current?.insertHtml(escapeHtml(placeholder))}
                      title={`Platzhalter ${placeholder} an der Schreibmarke einfügen`}
                      className="flex h-7 items-center rounded px-1.5 text-[12px] text-ink-2 hover:bg-black/5 hover:text-ink dark:hover:bg-white/10"
                    >
                      {ACK_PLACEHOLDER_LABEL[placeholder] ?? placeholder}
                    </button>
                  ))}
                </span>
              }
            />
          </div>
          <p className="mt-1.5 text-[12px] text-ink-3">
            Platzhalter: <code className="rounded bg-surface-2 px-1 font-mono">{"{{ticket.number}}"}</code> für die Ticketnummer (wie im Betreff),{" "}
            <code className="rounded bg-surface-2 px-1 font-mono">{"{{ticket.subject}}"}</code> für den Betreff des Tickets,{" "}
            <code className="rounded bg-surface-2 px-1 font-mono">{"{{contact.name}}"}</code> für den Namen des Ansprechpartners,{" "}
            <code className="rounded bg-surface-2 px-1 font-mono">{"{{sla.firstResponse}}"}</code> und <code className="rounded bg-surface-2 px-1 font-mono">{"{{sla.businessHours}}"}</code> für Reaktionszeit und Geschäftszeiten aus der SLA-Richtlinie des Tickets (z. B. „4 Stunden“, „Mo–Fr 8:00–17:00 Uhr“ – in der englischen Fassung „4 hours“, „Mon–Fri 8:00–17:00“). Was zwischen{" "}
            <code className="rounded bg-surface-2 px-1 font-mono">{"{{#sla}}"}</code> und <code className="rounded bg-surface-2 px-1 font-mono">{"{{/sla}}"}</code> steht, entfällt bei Tickets ohne SLA. Die Signatur wird nicht angehängt – Gruß und Absender gehören in den Text.
          </p>
          {!ack.bodyHtml && lang === "DE" ? <p className="mt-1 text-[12px] text-ink-3">Im Editor steht ein Vorschlag. Er wird erst mit „Text speichern“ oder beim Einschalten übernommen.</p> : null}
          <ErrorNote error={update.error} className="mt-2" />
          <div className="mt-3 flex items-center gap-2">
            <Button variant="primary" disabled={!dirty || empty || update.isPending} onClick={save}>
              {update.isPending ? "Wird gespeichert …" : "Text speichern"}
            </Button>
            {dirty ? <span className="text-[12px] text-ink-3">Nicht gespeicherte Änderungen</span> : null}
          </div>
        </div>
        <div className="min-w-0">
          <p className="mb-1 text-[12px] font-medium text-ink-2">Vorschau mit Beispielwerten{lang === "EN" ? " – englisch" : ""}</p>
          <div className="rounded-lg border border-dashed border-line-strong px-3 py-2.5" data-testid="ack-preview">
            <p className="mb-2 border-b border-line pb-2 text-[12px] text-ink-2">
              <span className="text-ink-3">Betreff:</span> {lang === "EN" && textOf(html.EN) === "" ? ack.example.subject : example.subject}
            </p>
            {textOf(current) === "" ? (
              <p className="text-ink-3">{lang === "EN" ? "Keine englische Fassung – englischsprachige Absender erhalten die deutsche Bestätigung." : "Kein Text."}</p>
            ) : (
              <RichTextPreview html={preview} ariaLabel="Vorschau der Eingangsbestätigung" />
            )}
          </div>
        </div>
      </div>
    </Panel>
  );
}

// ───────────────────────────── Antwortvorlagen ─────────────────────────────

function useTemplateMutation<T>(mutationFn: (input: T) => Promise<unknown>, message?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => {
      invalidateReplyTemplates(qc);
      if (message) toast.success(message);
    },
    onError: (error) => {
      showError(error);
      invalidateReplyTemplates(qc);
    },
  });
}

function TemplateForm({ template, nextSortOrder, onClose }: { template?: ReplyTemplateDto; nextSortOrder: number; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = React.useState(template?.name ?? "");
  const [bodyHtml, setBodyHtml] = React.useState(template?.bodyHtml ?? "");
  const [bodyHtmlEn, setBodyHtmlEn] = React.useState(template?.bodyHtmlEn ?? "");
  const [lang, setLang] = React.useState<Lang>("DE");
  const [isActive, setIsActive] = React.useState(template?.isActive ?? true);
  const save = useMutation({
    mutationFn: () => {
      const body: ReplyTemplatePatch = { name: name.trim(), bodyHtml, bodyHtmlEn: textOf(bodyHtmlEn) ? bodyHtmlEn : null, isActive, ...(template ? {} : { sortOrder: nextSortOrder }) };
      return template ? apiFetch(`/api/v1/admin/reply-templates/${template.id}`, { method: "PATCH", body }) : apiFetch("/api/v1/admin/reply-templates", { method: "POST", body });
    },
    onSuccess: () => {
      invalidateReplyTemplates(qc);
      toast.success(template ? "Antwortvorlage gespeichert" : "Antwortvorlage angelegt");
      onClose();
    },
  });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
      className="space-y-3"
    >
      <Field label="Name" hint="Unter diesem Namen erscheint die Vorlage im Menü „Vorlage“ des Antwort-Editors.">
        <Input value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} autoFocus />
      </Field>
      <div>
        <p className="mb-1 text-[12px] font-medium text-ink-2">Text</p>
        <LanguageTabs value={lang} onChange={setLang} hasEnglish={textOf(bodyHtmlEn) !== ""} label="Sprache der Vorlage" />
        {lang === "EN" ? (
          <EnglishFallbackNote>Optional. Im Antwort-Editor und in Erinnerungen von Regeln gilt die englische Fassung für englischsprachige Ansprechpartner; ohne sie die deutsche.</EnglishFallbackNote>
        ) : null}
        <div className={editorBox}>
          {lang === "DE" ? (
            <RichTextEditor key="DE" ariaLabel="Text der Vorlage" initialHtml={bodyHtml} placeholder="Text, der in die Antwort eingefügt wird …" onChange={setBodyHtml} minHeight={160} />
          ) : (
            <RichTextEditor key="EN" ariaLabel="Text der Vorlage (englisch)" initialHtml={bodyHtmlEn} placeholder="Text inserted into the reply …" onChange={setBodyHtmlEn} minHeight={160} />
          )}
        </div>
      </div>
      <label className="flex items-center gap-2">
        <Checkbox checked={isActive} onChange={(e) => setIsActive(e.target.checked)} /> Aktiv (im Antwort-Editor auswählbar)
      </label>
      <ErrorNote error={save.error} />
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Abbrechen
        </Button>
        <Button type="submit" variant="primary" disabled={save.isPending || !bodyHtml.trim() || name.trim().length < 2}>
          {template ? "Vorlage speichern" : "Vorlage anlegen"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function TemplatesPanel() {
  const templates = useAdminReplyTemplates();
  const confirm = useConfirm();
  const [dialog, setDialog] = React.useState<{ open: boolean; template?: ReplyTemplateDto }>({ open: false });
  const close = () => setDialog((d) => ({ ...d, open: false }));
  const items = templates.data ?? [];

  const setActive = useTemplateMutation(({ id, isActive }: { id: string; isActive: boolean }) => apiFetch(`/api/v1/admin/reply-templates/${id}`, { method: "PATCH", body: { isActive } }));
  const remove = useTemplateMutation((id: string) => apiFetch(`/api/v1/admin/reply-templates/${id}`, { method: "DELETE" }), "Antwortvorlage gelöscht");
  // Reihenfolge: Die Liste wird neu durchnummeriert; geändert werden nur Vorlagen, deren Platz sich verschiebt.
  const reorder = useTemplateMutation(async ({ index, delta }: { index: number; delta: -1 | 1 }) => {
    const order = [...items];
    const [moved] = order.splice(index, 1);
    order.splice(index + delta, 0, moved!);
    await Promise.all(order.map((t, position) => (t.sortOrder === (position + 1) * 10 ? null : apiFetch(`/api/v1/admin/reply-templates/${t.id}`, { method: "PATCH", body: { sortOrder: (position + 1) * 10 } }))));
  });
  const busy = setActive.isPending || remove.isPending || reorder.isPending;
  const nextSortOrder = Math.min(10_000, Math.max(0, ...items.map((t) => t.sortOrder)) + 10);

  return (
    <Panel
      title="Antwortvorlagen"
      description="Textbausteine für öffentliche Antworten. Im Antwort-Editor fügt das Menü „Vorlage“ den Text an der Schreibmarke ein."
      action={
        <Button variant="primary" size="sm" onClick={() => setDialog({ open: true })}>
          <Plus /> Vorlage anlegen
        </Button>
      }
    >
      <ErrorNote error={templates.error} className="m-3" />
      {templates.isLoading ? <Skeleton className="m-4 h-16" /> : null}
      {templates.isSuccess && items.length === 0 ? (
        <p className="px-4 py-6 text-center text-ink-2">Noch keine Antwortvorlagen. Legen Sie Textbausteine für wiederkehrende Antworten an – etwa eine Rückfrage nach Protokollen oder den Hinweis auf ein Wartungsfenster.</p>
      ) : null}
      {items.length > 0 ? (
        <table className="w-full min-w-[640px] border-collapse text-left">
          <thead>
            <tr className={headRow}>
              <th className={cn(th, "w-28 pl-4")}>Reihenfolge</th>
              <th className={cn(th, "w-56")}>Name</th>
              <th className={th}>Text</th>
              <th className={cn(th, "w-40")}>Status</th>
              <th className="w-20" />
            </tr>
          </thead>
          <tbody>
            {items.map((t, index) => (
              <tr key={t.id} className={cn(bodyRow, !t.isActive && "text-ink-3")}>
                <td className="pl-3">
                  <span className="flex">
                    <Button variant="ghost" size="icon-sm" disabled={busy || index === 0} onClick={() => reorder.mutate({ index, delta: -1 })} aria-label={`${t.name} nach oben`}>
                      <ArrowUp />
                    </Button>
                    <Button variant="ghost" size="icon-sm" disabled={busy || index === items.length - 1} onClick={() => reorder.mutate({ index, delta: 1 })} aria-label={`${t.name} nach unten`}>
                      <ArrowDown />
                    </Button>
                  </span>
                </td>
                <td className="max-w-56 truncate pr-3 font-medium" title={t.name}>
                  {t.name}
                  {t.bodyHtmlEn ? (
                    <span className="ml-1.5 rounded bg-surface-2 px-1 py-px text-[10px] font-medium text-ink-2" title="Mit englischer Fassung">
                      EN
                    </span>
                  ) : null}
                </td>
                <td className="max-w-0 truncate pr-3 text-[12px] text-ink-2">{excerpt(t.bodyHtml)}</td>
                <td>
                  <span className="flex items-center gap-1.5">
                    {t.isActive ? "Aktiv" : "Inaktiv"}
                    <Button variant="ghost" size="sm" disabled={busy} onClick={() => setActive.mutate({ id: t.id, isActive: !t.isActive })} aria-label={`${t.name} ${t.isActive ? "deaktivieren" : "aktivieren"}`}>
                      {t.isActive ? "Deaktivieren" : "Aktivieren"}
                    </Button>
                  </span>
                </td>
                <td className="pr-2 text-right">
                  <span className="flex justify-end gap-0.5">
                    <Button variant="ghost" size="icon-sm" onClick={() => setDialog({ open: true, template: t })} aria-label={`${t.name} bearbeiten`}>
                      <Pencil />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      disabled={busy}
                      onClick={async () => {
                        if (await confirm({ title: `Antwortvorlage „${t.name}“ löschen?`, description: "Bereits geschriebene Antworten bleiben unverändert. Die Vorlage selbst lässt sich nicht wiederherstellen.", confirmLabel: "Vorlage löschen", danger: true })) remove.mutate(t.id);
                      }}
                      aria-label={`${t.name} löschen`}
                    >
                      <Trash2 />
                    </Button>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <Dialog open={dialog.open} onOpenChange={(o) => !o && close()}>
        <DialogContent title={dialog.template ? "Antwortvorlage bearbeiten" : "Antwortvorlage anlegen"} wide>
          <TemplateForm template={dialog.template} nextSortOrder={nextSortOrder} onClose={close} />
        </DialogContent>
      </Dialog>
    </Panel>
  );
}

// ───────────────────────────── Bereich ─────────────────────────────

/** Verwaltung → E-Mail: Zustand des Postfachs, Verbindungstest, Pause, Signatur, Eingangsbestätigung, Weiterleitungsziele und Antwortvorlagen. */
export function MailTab() {
  const settings = useMailSettings();
  const canManageSurvey = useCan("survey.manage");
  const status = useMailStatus();
  return (
    <div className="space-y-5">
      <ErrorNote error={settings.error} />
      {settings.isLoading ? <Skeleton className="h-40" /> : null}
      {settings.data ? (
        settings.data.enabled ? (
          <>
            <MailboxPanel settings={settings.data} status={status.data} />
            <SignaturePanel settings={settings.data} />
            <AcknowledgementPanel settings={settings.data} />
          </>
        ) : (
          <NotConfigured />
        )
      ) : null}
      <ReplyGreetingPanel />
      {canManageSurvey ? <SolvedNoticePanel /> : null}
      {canManageSurvey ? <SurveyPanel /> : null}
      <ForwardTargetsPanel />
      <TemplatesPanel />
    </div>
  );
}
