"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing, Mail, MonitorSmartphone, Moon, Send, Smartphone, Trash2 } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox, Input } from "@/components/ui/input";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import type { NotificationType } from "@/generated/prisma/enums";
import { apiFetch } from "@/lib/client/api";
import { currentPushDevice, disablePush, enablePush, pushSupport, type PushSupport } from "@/lib/client/push";
import { showError } from "@/lib/client/queries";
import { formatRelative } from "@/lib/format";
import { cn, type Serialized } from "@/lib/utils";
import type { Channels } from "@/modules/notifications/preferences";
import type { NotificationSettingsView } from "@/modules/notifications/service";

type SettingsDto = Serialized<NotificationSettingsView>;
type Form = Pick<SettingsDto, "channels" | "quietHoursEnabled" | "quietStartMinutes" | "quietEndMinutes" | "quietWeekends" | "urgentBypassesQuiet" | "timezone">;

const subscribeNever = () => () => undefined;

const toTime = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const fromTime = (value: string) => {
  const [h, m] = value.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

function Section({ title, icon: Icon, description, children, action }: { title: string; icon: React.ComponentType<{ className?: string }>; description?: React.ReactNode; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-line bg-surface" aria-label={title}>
      <header className="flex flex-wrap items-start justify-between gap-2 border-b border-line px-4 py-3 max-sm:px-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 font-semibold">
            <Icon className="size-4 text-ink-3" /> {title}
          </h2>
          {description ? <p className="mt-0.5 text-[12px] text-ink-2">{description}</p> : null}
        </div>
        {action}
      </header>
      <div className="px-4 py-3 max-sm:px-3">{children}</div>
    </section>
  );
}

const SUPPORT_HINT: Record<Exclude<PushSupport, "supported">, string> = {
  unsupported: "Dieser Browser unterstützt keine Push-Benachrichtigungen.",
  "ios-install": "Auf dem iPhone und iPad funktionieren Push-Benachrichtigungen nur für die App auf dem Home-Bildschirm (ab iOS 16.4): In Safari „Teilen“ → „Zum Home-Bildschirm“, dann die App öffnen und hier aktivieren.",
  denied: "Benachrichtigungen sind für diese Website im Browser blockiert. Bitte in den Website-Einstellungen des Browsers erlauben.",
};

/** Mein Profil → Benachrichtigungen: Kanäle je Art, Ruhezeit, Geräte für Web Push, Testbenachrichtigung. */
export function NotificationSettings() {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ["me", "notification-settings"], queryFn: () => apiFetch<SettingsDto>("/api/v1/me/notification-settings") });
  const data = query.data;
  // Bearbeiteter Stand; ohne Änderung gilt der gespeicherte.
  const [draft, setForm] = React.useState<Form | null>(null);
  const saved: Form | null = data ? { channels: data.channels, quietHoursEnabled: data.quietHoursEnabled, quietStartMinutes: data.quietStartMinutes, quietEndMinutes: data.quietEndMinutes, quietWeekends: data.quietWeekends, urgentBypassesQuiet: data.urgentBypassesQuiet, timezone: data.timezone } : null;
  const form = draft ?? saved;
  // Fähigkeiten des Browsers (die Erlaubnis kann sich ändern): bei jedem Rendern frisch gelesen, auf dem Server „nicht unterstützt“.
  const support = React.useSyncExternalStore<PushSupport>(subscribeNever, pushSupport, () => "unsupported");
  const [thisDevice, setThisDevice] = React.useState<string | null>(null);
  React.useEffect(() => {
    let active = true;
    currentPushDevice()
      .then((id) => active && setThisDevice(id))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const dirty = Boolean(draft && saved && JSON.stringify(draft) !== JSON.stringify(saved));
  const refresh = () => qc.invalidateQueries({ queryKey: ["me", "notification-settings"] });

  const save = useMutation({
    mutationFn: () => apiFetch<SettingsDto>("/api/v1/me/notification-settings", { method: "PUT", body: form }),
    onSuccess: (next) => {
      qc.setQueryData(["me", "notification-settings"], next);
      setForm(null);
      toast.success("Einstellungen gespeichert");
    },
  });
  const enable = useMutation({
    mutationFn: () => enablePush(data!.push.publicKey!),
    onSuccess: (id) => {
      setThisDevice(id);
      void refresh();
      toast.success("Push-Benachrichtigungen auf diesem Gerät aktiviert");
    },
    onError: showError,
  });
  const disable = useMutation({
    mutationFn: () => disablePush(),
    onSuccess: () => {
      setThisDevice(null);
      void refresh();
      toast.success("Push-Benachrichtigungen auf diesem Gerät ausgeschaltet");
    },
    onError: showError,
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/v1/me/push-subscriptions/${id}`, { method: "DELETE" }),
    onSuccess: (_r, id) => {
      if (id === thisDevice) void disablePush().then(() => setThisDevice(null));
      void refresh();
      toast.success("Gerät entfernt");
    },
    onError: showError,
  });
  const test = useMutation({
    mutationFn: () => apiFetch<{ devices: number; email: boolean }>("/api/v1/me/notifications/test", { method: "POST" }),
    onSuccess: (r) => {
      const channels = ["in der Anwendung", ...(r.devices ? [`an ${r.devices === 1 ? "1 Gerät" : `${r.devices} Geräte`}`] : []), ...(r.email ? ["per E-Mail"] : [])];
      toast.success(`Testbenachrichtigung unterwegs: ${channels.join(", ")}. Sie kommt in wenigen Sekunden an.`);
    },
    onError: showError,
  });

  if (query.error) return <ErrorNote error={query.error} />;
  if (!data || !form) return <Skeleton className="h-64" />;

  const setChannel = (type: NotificationType, key: keyof Channels, value: boolean) => setForm({ ...form, channels: { ...form.channels, [type]: { ...form.channels[type], [key]: value } } });
  const groups = [...new Set(data.preferences.map((p) => p.group))];
  const pushOff = !data.push.available;
  const emailOff = !data.email.available;

  return (
    <div className="space-y-4">
      <Section
        title="Benachrichtigungen"
        icon={BellRing}
        description="Wählen Sie je Anlass, wo Sie benachrichtigt werden: in der Anwendung (Glocke), als Push-Nachricht auf Ihren Geräten oder per E-Mail."
      >
        <div className="-mx-1 overflow-x-auto">
          <table className="w-full min-w-[320px] border-collapse text-left">
            <thead>
              <tr className="text-[12px] text-ink-3">
                <th className="py-1 pl-1 font-medium">Anlass</th>
                <th className="w-16 py-1 text-center font-medium max-sm:w-12">
                  <span className="max-sm:hidden">In-App</span>
                  <span className="sm:hidden">App</span>
                </th>
                <th className="w-16 py-1 text-center font-medium max-sm:w-12" title={pushOff ? "Web Push ist auf dem Server nicht eingerichtet" : undefined}>
                  Push
                </th>
                <th className="w-16 py-1 text-center font-medium max-sm:w-12" title={emailOff ? "Ohne eingerichtetes Support-Postfach gibt es keine E-Mails" : undefined}>
                  E-Mail
                </th>
              </tr>
            </thead>
            {groups.map((group) => (
              <tbody key={group}>
                <tr>
                  <th colSpan={4} className="pt-3 pb-1 pl-1 text-[11px] font-semibold tracking-wide text-ink-3 uppercase">
                    {group}
                  </th>
                </tr>
                {data.preferences
                  .filter((p) => p.group === group)
                  .map((p) => {
                    const c = form.channels[p.type];
                    return (
                      <tr key={p.type} className="border-t border-line" data-type={p.type}>
                        <td className="py-1.5 pr-2 pl-1">
                          <span className="block">{p.label}</span>
                          {p.hint ? <span className="block text-[12px] text-ink-3">{p.hint}</span> : null}
                        </td>
                        <td className="text-center">
                          <Checkbox aria-label={`${p.label}: in der Anwendung`} checked={c.inApp} onChange={(e) => setChannel(p.type, "inApp", e.target.checked)} />
                        </td>
                        <td className="text-center">
                          <Checkbox aria-label={`${p.label}: Push`} checked={c.push} disabled={pushOff} onChange={(e) => setChannel(p.type, "push", e.target.checked)} />
                        </td>
                        <td className="text-center">
                          <Checkbox aria-label={`${p.label}: E-Mail`} checked={c.email} disabled={emailOff} onChange={(e) => setChannel(p.type, "email", e.target.checked)} />
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            ))}
          </table>
        </div>
        <p className="mt-3 text-[12px] text-ink-3">
          {emailOff ? "E-Mails sind nicht verfügbar, weil kein Support-Postfach eingerichtet ist. " : `E-Mails gehen an ${data.email.address}. `}
          {pushOff ? "Push-Benachrichtigungen sind auf diesem Server nicht eingerichtet." : "Push-Nachrichten enthalten nur Anlass, Ticketnummer und Betreff – keine Nachrichtentexte."}
        </p>
      </Section>

      <Section title="Ruhezeit" icon={Moon} description="In der Ruhezeit kommen keine Push-Nachrichten und E-Mails – die Glocke in der Anwendung zeigt weiterhin alles an.">
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <label className="flex items-center gap-2">
              <Checkbox checked={form.quietHoursEnabled} onChange={(e) => setForm({ ...form, quietHoursEnabled: e.target.checked })} /> Täglich von
            </label>
            <Input type="time" aria-label="Ruhezeit von" value={toTime(form.quietStartMinutes)} onChange={(e) => setForm({ ...form, quietStartMinutes: fromTime(e.target.value) })} disabled={!form.quietHoursEnabled} className="w-32 pointer-coarse:w-36" />
            <span>bis</span>
            <Input type="time" aria-label="Ruhezeit bis" value={toTime(form.quietEndMinutes)} onChange={(e) => setForm({ ...form, quietEndMinutes: fromTime(e.target.value) })} disabled={!form.quietHoursEnabled} className="w-32 pointer-coarse:w-36" />
            <span className="text-[12px] text-ink-3">Uhr ({form.timezone})</span>
          </div>
          <label className="flex items-center gap-2">
            <Checkbox checked={form.quietWeekends} onChange={(e) => setForm({ ...form, quietWeekends: e.target.checked })} /> Am Wochenende (Samstag und Sonntag) ganztägig
          </label>
          <label className="flex items-start gap-2">
            <Checkbox className="mt-0.5" checked={form.urgentBypassesQuiet} onChange={(e) => setForm({ ...form, urgentBypassesQuiet: e.target.checked })} />
            <span>
              Dringendes trotzdem zustellen
              <span className="block text-[12px] text-ink-3">Tickets mit Priorität „Dringend“ und überschrittene SLA-Fristen</span>
            </span>
          </label>
        </div>
      </Section>

      {/* Erst mit Änderungen sichtbar – auf dem Smartphone verdeckt die Leiste sonst dauerhaft Inhalt. */}
      <div className={cn("sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center justify-end gap-2 bg-canvas/95 px-1 py-2 backdrop-blur", !dirty && !save.error && "hidden")}>
        <ErrorNote error={save.error} className="mr-auto" />
        {dirty ? <span className="text-[12px] text-ink-3 max-sm:hidden">Ungespeicherte Änderungen</span> : null}
        <Button variant="ghost" disabled={!dirty || save.isPending} onClick={() => setForm(null)}>
          Verwerfen
        </Button>
        <Button variant="primary" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
          Einstellungen speichern
        </Button>
      </div>

      <Section
        title="Geräte für Push-Benachrichtigungen"
        icon={MonitorSmartphone}
        description="Jeder Browser und jede installierte App meldet sich einzeln an – am Arbeitsplatz und auf dem Smartphone."
        action={
          data.push.available && support === "supported" ? (
            thisDevice ? (
              <Button size="sm" onClick={() => disable.mutate()} disabled={disable.isPending}>
                Auf diesem Gerät ausschalten
              </Button>
            ) : (
              <Button size="sm" variant="primary" onClick={() => enable.mutate()} disabled={enable.isPending}>
                <Smartphone /> Auf diesem Gerät aktivieren
              </Button>
            )
          ) : null
        }
      >
        {!data.push.available ? (
          <p className="text-ink-2">Web Push ist auf diesem Server nicht eingerichtet (VAPID-Schlüssel fehlen). Benachrichtigungen kommen in der Anwendung und – falls gewählt – per E-Mail.</p>
        ) : support !== "supported" ? (
          <p className="rounded-md border border-dashed border-line-strong px-3 py-2 text-ink-2">{SUPPORT_HINT[support]}</p>
        ) : null}
        {data.devices.length ? (
          <ul className="mt-2 divide-y divide-line rounded-md border border-line" aria-label="Registrierte Geräte">
            {data.devices.map((d) => (
              <li key={d.id} className="flex items-center gap-2 px-3 py-2">
                <Smartphone className="size-4 shrink-0 text-ink-3" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">
                    {d.label}
                    {d.id === thisDevice ? <span className="ml-2 rounded bg-accent-soft px-1.5 py-0.5 text-[11px] font-medium text-accent">dieses Gerät</span> : null}
                  </span>
                  <span className={cn("block text-[12px]", d.failures > 0 ? "text-danger" : "text-ink-3")}>
                    {d.failures > 0 ? `${d.failures} Fehlversuch(e) in Folge` : d.lastSuccessAt ? `zuletzt erreicht ${formatRelative(d.lastSuccessAt)}` : `angemeldet ${formatRelative(d.createdAt)}`}
                  </span>
                </span>
                <Button variant="ghost" size="icon-sm" aria-label={`${d.label} entfernen`} onClick={() => remove.mutate(d.id)} disabled={remove.isPending}>
                  <Trash2 />
                </Button>
              </li>
            ))}
          </ul>
        ) : data.push.available ? (
          <p className="mt-2 text-[12px] text-ink-3">Noch kein Gerät angemeldet.</p>
        ) : null}
        <p className="mt-2 text-[12px] text-ink-3">iPhone und iPad: nur als App auf dem Home-Bildschirm (Safari → „Teilen“ → „Zum Home-Bildschirm“), ab iOS 16.4.</p>
      </Section>

      <Section title="Testen" icon={Send} description="Sendet eine Testbenachrichtigung an alle Ihre Geräte und – falls verfügbar – per E-Mail, unabhängig von Einstellungen und Ruhezeit.">
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => test.mutate()} disabled={test.isPending}>
            <Send /> Testbenachrichtigung senden
          </Button>
          {emailOff ? null : (
            <span className="inline-flex items-center gap-1 text-[12px] text-ink-3">
              <Mail className="size-3.5" /> {data.email.address}
            </span>
          )}
        </div>
      </Section>
    </div>
  );
}
