"use client";

import { Wand2 } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input, NativeSelect } from "@/components/ui/input";
import { ErrorNote } from "@/components/ui/misc";
import { Dialog, DialogContent } from "@/components/ui/overlays";
import { showError } from "@/lib/client/queries";
import { useRuleOptions, useSaveRule, useSaveTicketSettings, useTicketSettings } from "@/lib/client/automation";
import type { RuleInput } from "@/modules/automation/schemas";
import { Panel } from "./shared";

const TAG = "erinnert";

/**
 * Vorlage „Erinnerung und automatisches Schließen“: legt zwei zeitbasierte Regeln an – nach X Tagen „Wartet auf
 * Kunde“ eine Erinnerung per E-Mail (Antwortvorlage) und den Tag „erinnert“, nach weiteren Y Tagen ohne Rückmeldung
 * „Gelöst“ oder „Geschlossen“ mit interner Notiz. Antwortet der Kunde, beginnt die Wartezeit von vorn.
 * Die Regeln entstehen ausgeschaltet; einschalten in der Liste.
 */
export function ReminderPresetButton() {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        <Wand2 /> Vorlage: Erinnern und schließen
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        {open ? <ReminderPresetForm onDone={() => setOpen(false)} /> : null}
      </Dialog>
    </>
  );
}

function ReminderPresetForm({ onDone }: { onDone: () => void }) {
  const options = useRuleOptions();
  const save = useSaveRule();
  const templates = (options.data?.templates ?? []).filter((t) => t.isActive);
  const [remindAfter, setRemindAfter] = React.useState(14);
  const [closeAfter, setCloseAfter] = React.useState(7);
  const [templateId, setTemplateId] = React.useState("");
  const [finalStatus, setFinalStatus] = React.useState<"SOLVED" | "CLOSED">("CLOSED");
  const [activate, setActivate] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const chosen = templateId || templates[0]?.id || "";

  async function create() {
    if (!chosen) return toast.error("Bitte zuerst eine Antwortvorlage für die Erinnerung anlegen (Verwaltung → Antwortvorlagen).");
    setBusy(true);
    try {
      const reminder: RuleInput = {
        name: `Erinnerung nach ${remindAfter} Tagen „Wartet auf Kunde“`,
        description: "Angelegt mit der Vorlage „Erinnern und schließen“.",
        isActive: activate,
        trigger: "TIME_ELAPSED",
        triggerConfig: { time: { kind: "STATUS_SINCE", status: "PENDING", amount: remindAfter, unit: "DAYS" } },
        conditions: { all: [], any: [] },
        actions: [
          { type: "EMAIL_CUSTOMER", templateId: chosen },
          { type: "ADD_TAGS", tags: [TAG] },
        ],
        allowCustomerEmail: true,
        allowAutoSolve: false,
      };
      const close: RuleInput = {
        name: `${finalStatus === "CLOSED" ? "Schließen" : "Lösen"} nach weiteren ${closeAfter} Tagen ohne Rückmeldung`,
        description: "Angelegt mit der Vorlage „Erinnern und schließen“. Greift nur nach einer Erinnerung (Tag „erinnert“).",
        isActive: activate,
        trigger: "TIME_ELAPSED",
        triggerConfig: { time: { kind: "STATUS_SINCE", status: "PENDING", amount: remindAfter + closeAfter, unit: "DAYS" } },
        conditions: { all: [{ field: "tags", op: "has_any", values: [TAG] }], any: [] },
        actions: [
          { type: "ADD_NOTE", bodyHtml: `<p>Automatisch ${finalStatus === "CLOSED" ? "geschlossen" : "gelöst"}: keine Rückmeldung des Kunden ${closeAfter} Tage nach der Erinnerung.</p>` },
          { type: "REMOVE_TAGS", tags: [TAG] },
          { type: "SET_STATUS", status: finalStatus },
        ],
        allowCustomerEmail: false,
        allowAutoSolve: true,
      };
      await save.mutateAsync({ rule: reminder });
      await save.mutateAsync({ rule: close });
      toast.success(activate ? "Zwei Regeln angelegt und eingeschaltet." : "Zwei Regeln angelegt – noch ausgeschaltet. Prüfen und in der Liste einschalten.");
      onDone();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <DialogContent title="Erinnern und automatisch schließen" description="Legt zwei Regeln an. Antwortet der Kunde, beginnt die Wartezeit von vorn.">
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Erinnerung nach (Tage)" hint="seit „Wartet auf Kunde“">
            <Input type="number" min={1} max={365} value={remindAfter} onChange={(e) => setRemindAfter(Math.max(1, Number(e.target.value) || 1))} />
          </Field>
          <Field label="Danach schließen nach (Tage)" hint="ohne Rückmeldung">
            <Input type="number" min={1} max={365} value={closeAfter} onChange={(e) => setCloseAfter(Math.max(1, Number(e.target.value) || 1))} />
          </Field>
        </div>
        <Field label="E-Mail der Erinnerung" hint="Antwortvorlage, die an den Ansprechpartner geht">
          <NativeSelect value={chosen} onChange={(e) => setTemplateId(e.target.value)}>
            {templates.length === 0 ? <option value="">Keine Antwortvorlage vorhanden</option> : null}
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Am Ende">
          <NativeSelect value={finalStatus} onChange={(e) => setFinalStatus(e.target.value as "SOLVED" | "CLOSED")}>
            <option value="CLOSED">Geschlossen (endgültig)</option>
            <option value="SOLVED">Gelöst (der Kunde kann noch antworten)</option>
          </NativeSelect>
        </Field>
        <label className="flex items-center gap-2 text-[13px]">
          <Checkbox checked={activate} onChange={(e) => setActivate(e.target.checked)} /> Regeln sofort einschalten
        </label>
        <p className="text-[12px] text-ink-3">
          Ablauf: {remindAfter} Tage „Wartet auf Kunde“ → Erinnerung per E-Mail → weitere {closeAfter} Tage ohne Antwort → {finalStatus === "CLOSED" ? "Geschlossen" : "Gelöst"} mit interner Notiz.
        </p>
        <ErrorNote error={save.error} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onDone}>
            Abbrechen
          </Button>
          <Button variant="primary" disabled={busy || options.isLoading} onClick={() => void create()}>
            Regeln anlegen
          </Button>
        </div>
      </div>
    </DialogContent>
  );
}

/** Gelöste Tickets nach X Tagen endgültig schließen (0 = nie). */
export function AutoClosePanel() {
  const settings = useTicketSettings();
  const save = useSaveTicketSettings();
  const [draft, setDraft] = React.useState<string | null>(null);
  const value = draft ?? (settings.data ? String(settings.data.autoCloseSolvedAfterDays) : "");
  return (
    <Panel title="Gelöste Tickets schließen" description="Gelöste Tickets werden nach dieser Frist automatisch endgültig geschlossen. 0 = nie automatisch schließen.">
      <form
        className="flex flex-wrap items-end gap-3 px-4 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          const days = Math.max(0, Math.min(365, Math.round(Number(value) || 0)));
          save.mutate({ autoCloseSolvedAfterDays: days }, { onSuccess: () => (setDraft(null), toast.success(days === 0 ? "Gelöste Tickets werden nicht mehr automatisch geschlossen." : `Gelöste Tickets werden nach ${days} Tagen geschlossen.`)) });
        }}
      >
        <Field label="Schließen nach (Tage)" hint={settings.data?.fromServerDefault ? "Derzeit die Vorgabe der Server-Konfiguration" : undefined}>
          <Input type="number" min={0} max={365} value={value} onChange={(e) => setDraft(e.target.value)} className="w-32" />
        </Field>
        <Button type="submit" size="sm" disabled={save.isPending || draft === null}>
          Speichern
        </Button>
      </form>
    </Panel>
  );
}
