"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link2, X } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { PriorityMark, SatisfactionBadge, StatusBadge, TagChip } from "@/components/common/badges";
import { Picker } from "@/components/common/picker";
import { Button } from "@/components/ui/button";
import { CLOSE_TICKET_CONFIRM, useConfirm } from "@/components/ui/confirm";
import { Input } from "@/components/ui/input";
import { Avatar } from "@/components/ui/misc";
import type { TicketChannel, TicketPriority, TicketStatus } from "@/generated/prisma/enums";
import { apiFetch } from "@/lib/client/api";
import { useMailStatus, useTicketMail } from "@/lib/client/mail";
import { invalidateTicket, showError, useCan, useMeta, useOrganizationOptions, useUpdateTicket, type TicketDto } from "@/lib/client/queries";
import { formatDateTime, fromLocalInputValue, toLocalInputValue } from "@/lib/format";
import { CHANNEL_LABEL, LINK_LABEL, LINK_LABEL_INVERSE, PORTAL_PRIORITY_LABEL, PRIORITY_LABEL, PRIORITY_ORDER, STATUS_LABEL, STATUS_ORDER } from "@/lib/labels";
import { parseRecipientInput } from "@/lib/mail-ui";
import { toast } from "sonner";
import { ResolutionSection, useResolutionGuard } from "./resolution";
import { SidebarSection } from "./sidebar-state";
import { TaskSection } from "./tasks";

const USER_CHANNELS: readonly TicketChannel[] = ["MANUAL", "PHONE", "EMAIL"];
type UserChannel = "MANUAL" | "PHONE" | "EMAIL";

/** Höchstzahl der CC-Empfänger eines Tickets (wie auf dem Server). */
const MAX_CC = 20;

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-1.5">
      <span className="text-[12px] text-ink-3" title={hint}>
        {label}
      </span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

type DateTimeFieldProps = { label: string; value: string | null; onCommit: (iso: string | null) => void; disabled?: boolean };

function DateTimeFieldInner({ label, value, onCommit, disabled }: DateTimeFieldProps) {
  const [local, setLocal] = React.useState(toLocalInputValue(value));
  const commit = () => {
    const iso = fromLocalInputValue(local);
    if ((iso ?? null) !== (value ? new Date(value).toISOString() : null)) onCommit(iso);
  };
  return <Input type="datetime-local" aria-label={label} value={local} disabled={disabled} onChange={(e) => setLocal(e.target.value)} onBlur={commit} className="h-7 border-transparent bg-transparent px-1.5 hover:border-line-strong" />;
}

/** Datum/Uhrzeit-Feld, das beim Verlassen speichert. Ändert sich der gespeicherte Wert, startet das Feld neu (key). */
function DateTimeField(props: DateTimeFieldProps) {
  return <DateTimeFieldInner key={props.value ?? "leer"} {...props} />;
}

function FollowUpNote({ value, disabled, onCommit }: { value: string | null; disabled: boolean; onCommit: (note: string | null) => void }) {
  const [note, setNote] = React.useState(value ?? "");
  return (
    <Input
      aria-label="Notiz zur Wiedervorlage"
      placeholder="Notiz, z. B. Rückruf nach Hotfix"
      value={note}
      disabled={disabled}
      maxLength={500}
      onChange={(e) => setNote(e.target.value)}
      onBlur={() => note !== (value ?? "") && onCommit(note || null)}
      className="h-7"
    />
  );
}

/** Linke Spalte: Eigenschaften des Tickets. Jede Änderung wird sofort gespeichert und protokolliert. */
export function TicketProperties({ ticket, onLink }: { ticket: TicketDto; onLink: () => void }) {
  const qc = useQueryClient();
  const meta = useMeta();
  const options = useOrganizationOptions(ticket.organization.id);
  const update = useUpdateTicket(ticket.number);
  // Geschlossen oder im Papierkorb: alle Eigenschaften schreibgeschützt.
  const deleted = ticket.deletedAt !== null;
  const closed = ticket.status === "CLOSED" || deleted;
  const confirm = useConfirm();
  const patch = (changes: Parameters<typeof update.mutate>[0]) => update.mutate(changes);
  const resolutionGuard = useResolutionGuard(ticket);
  const canWriteTasks = useCan("ticket.write");
  /** Ergänzt den aktuell gesetzten Wert, falls er (z. B. weil inzwischen deaktiviert) nicht mehr zur Auswahl steht. */
  const withCurrent = <T extends { value: string }>(options: T[], current: T | null): T[] => (current && !options.some((o) => o.value === current.value) ? [...options, current] : options);

  const unlink = useMutation({
    mutationFn: (linkId: string) => apiFetch(`/api/v1/tickets/${ticket.number}/links/${linkId}`, { method: "DELETE" }),
    onSuccess: () => invalidateTicket(qc, ticket.number),
    onError: showError,
  });

  // CC-Empfänger für E-Mail-Antworten: nur mit eingerichteter Anbindung von Belang (oder wenn bereits welche hinterlegt sind).
  const mailStatus = useMailStatus();
  const showCc = Boolean(mailStatus.data?.enabled) || ticket.ccEmails.length > 0;
  const mailInfo = useTicketMail(ticket.number, showCc);
  const ownMailbox = mailInfo.data?.mailbox ?? mailStatus.data?.mailbox?.address ?? null;
  const ccOptions = [
    ...(mailInfo.data?.suggestions ?? []).filter((s) => !mailInfo.data?.defaultTo.some((t) => t.address === s.address)).map((s) => ({ value: s.address, label: s.name ?? s.address, hint: s.name ? s.address : undefined })),
    ...ticket.ccEmails.filter((a) => !mailInfo.data?.suggestions.some((s) => s.address === a)).map((a) => ({ value: a, label: a })),
  ];
  const addCc = (text: string) => {
    const { valid, invalid } = parseRecipientInput(text);
    if (invalid.length > 0) return toast.error(`„${invalid[0]}“ ist keine gültige E-Mail-Adresse.`);
    if (ownMailbox && valid.some((v) => v.address === ownMailbox)) return toast.error("Das Support-Postfach selbst kann nicht Empfänger sein.");
    const next = [...new Set([...ticket.ccEmails, ...valid.map((v) => v.address)])];
    if (next.length > MAX_CC) return toast.error(`Höchstens ${MAX_CC} CC-Empfänger je Ticket.`);
    if (next.length !== ticket.ccEmails.length) patch({ ccEmails: next });
  };

  const users = meta.data?.users ?? [];
  const me = meta.data?.me;
  const tagOptions = [...new Set([...(meta.data?.tags ?? []), ...ticket.tags])].map((t) => ({ value: t, label: t }));
  const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
  const tomorrowNine = () => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(9, 0, 0, 0);
    return d.toISOString();
  };

  const linkCount = ticket.links.length + ticket.mergedFrom.length + (ticket.mergedInto ? 1 : 0);

  return (
    <div className="space-y-5 px-4 py-4">
      <section className="space-y-1" aria-label="Eigenschaften">
        <Row label="Status">
          <Picker
            variant="inline"
            label="Status"
            disabled={closed}
            options={STATUS_ORDER.filter((s) => s !== "NEW" || ticket.status === "NEW").map((s) => ({ value: s, label: STATUS_LABEL[s] }))}
            value={ticket.status}
            onChange={async (v) => {
              if (!v || v === ticket.status) return;
              // „Geschlossen“ ist endgültig – einzige Statusänderung mit Rückfrage.
              if (v === "CLOSED" && !(await confirm(CLOSE_TICKET_CONFIRM()))) return;
              // Pflicht beim Lösen: erst die Lösung erfassen, dann beides zusammen speichern.
              const resolution = await resolutionGuard.guard(v as TicketStatus);
              if (!resolution) return;
              patch({ ...resolution, status: v as TicketStatus });
            }}
            renderValue={() => <StatusBadge status={ticket.status} />}
          />
        </Row>
        <Row label="Priorität">
          <Picker
            variant="inline"
            label="Priorität"
            disabled={closed}
            options={[...PRIORITY_ORDER].reverse().map((p) => ({ value: p, label: PRIORITY_LABEL[p], icon: <PriorityMark priority={p} withLabel={false} /> }))}
            value={ticket.priority}
            onChange={(v) => v && v !== ticket.priority && patch({ priority: v as TicketPriority })}
            renderValue={() => <PriorityMark priority={ticket.priority} />}
          />
        </Row>
        {ticket.requestedPriority ? (
          <Row label="Wunsch des Kunden" hint="Dringlichkeit, die der Kunde beim Eröffnen im Kundenportal angegeben hat – die Priorität legen Sie fest.">
            <span className="text-[12px] text-ink-2" data-testid="requested-priority">
              {PORTAL_PRIORITY_LABEL[ticket.requestedPriority]} ({PRIORITY_LABEL[ticket.requestedPriority]})
            </span>
          </Row>
        ) : null}
        <Row label="Bearbeiter">
          <Picker
            variant="inline"
            label="Bearbeiter"
            disabled={closed}
            clearable
            placeholder="Nicht zugewiesen"
            options={users.map((u) => ({ value: u.id, label: u.id === me?.id ? `${u.name} (ich)` : u.name, hint: u.email }))}
            value={ticket.assignee?.id ?? null}
            onChange={(v) => patch({ assigneeId: v })}
            className="max-w-full"
            renderValue={() =>
              ticket.assignee ? (
                <span className="flex items-center gap-1.5">
                  <Avatar name={ticket.assignee.name} size={18} />
                  <span className="truncate">{ticket.assignee.name}</span>
                </span>
              ) : (
                <span className="text-ink-3">Nicht zugewiesen</span>
              )
            }
          />
          {!closed && me && ticket.assignee?.id !== me.id ? (
            <button type="button" className="ml-1.5 block rounded text-[12px] font-medium text-accent hover:underline" onClick={() => patch({ assigneeId: me.id })}>
              Mir zuweisen
            </button>
          ) : null}
        </Row>
        <Row label="Ansprechpartner">
          <Picker
            variant="inline"
            label="Ansprechpartner"
            disabled={closed}
            clearable
            placeholder="Kein Ansprechpartner"
            options={withCurrent(
              options.data?.contacts.map((c) => ({ value: c.id, label: c.name, hint: c.email ?? undefined })) ?? [],
              ticket.contact ? { value: ticket.contact.id, label: ticket.contact.name, hint: "nicht mehr aktiv" } : null,
            )}
            value={ticket.contact?.id ?? null}
            onChange={(v) => patch({ contactId: v })}
          />
        </Row>
        <Row label="Kategorie">
          <Picker
            variant="inline"
            label="Kategorie"
            disabled={closed}
            clearable
            placeholder="Keine Kategorie"
            options={withCurrent(meta.data?.categories.map((c) => ({ value: c.id, label: c.name })) ?? [], ticket.category ? { value: ticket.category.id, label: ticket.category.name } : null)}
            value={ticket.category?.id ?? null}
            onChange={(v) => patch({ categoryId: v })}
          />
        </Row>
        <Row label="Supportvertrag">
          <Picker
            variant="inline"
            label="Supportvertrag"
            disabled={closed}
            clearable
            placeholder="Kein Vertrag"
            options={withCurrent(options.data?.contracts.map((c) => ({ value: c.id, label: c.name })) ?? [], ticket.contract ? { value: ticket.contract.id, label: ticket.contract.name } : null)}
            value={ticket.contract?.id ?? null}
            onChange={(v) => patch({ contractId: v })}
          />
        </Row>
        <Row label="Kanal">
          <Picker
            variant="inline"
            label="Kanal"
            disabled={closed}
            // „Monitoring“ setzt nur das Monitoring selbst; ein solches Ticket zeigt den Kanal weiter an, wählbar ist er nicht.
            options={[...USER_CHANNELS, ...(USER_CHANNELS.includes(ticket.channel) ? [] : [ticket.channel])].map((c) => ({ value: c, label: CHANNEL_LABEL[c] }))}
            value={ticket.channel}
            onChange={(v) => v && v !== ticket.channel && USER_CHANNELS.includes(v as TicketChannel) && patch({ channel: v as UserChannel })}
          />
        </Row>
        {showCc ? (
          <Row label="E-Mail-CC" hint="Diese Adressen sind bei Antworten per E-Mail als CC vorbelegt. Weitere Empfänger eingehender E-Mails des Kunden kommen von selbst hinzu.">
            <Picker
              multiple
              variant="inline"
              label="E-Mail-CC"
              disabled={closed}
              searchPlaceholder="Adresse suchen oder eingeben …"
              createLabel={(text) => `„${text}“ hinzufügen`}
              options={ccOptions}
              value={ticket.ccEmails}
              onChange={(ccEmails) => (ccEmails.length > MAX_CC ? toast.error(`Höchstens ${MAX_CC} CC-Empfänger je Ticket.`) : patch({ ccEmails }))}
              onCreate={addCc}
              className="h-auto min-h-7 max-w-full py-1"
              renderValue={() =>
                ticket.ccEmails.length ? (
                  <span className="flex flex-wrap gap-1">
                    {ticket.ccEmails.map((address) => (
                      <span key={address} className="inline-flex h-5 max-w-full items-center rounded border border-line bg-surface-2 px-1.5 text-[11px] text-ink-2" title={address}>
                        <span className="truncate">{address}</span>
                      </span>
                    ))}
                  </span>
                ) : (
                  <span className="text-ink-3">Keine CC-Empfänger</span>
                )
              }
            />
          </Row>
        ) : null}
        <Row label="Tags">
          <Picker
            multiple
            variant="inline"
            label="Tags"
            disabled={closed}
            searchPlaceholder="Tag suchen oder anlegen …"
            options={tagOptions}
            value={ticket.tags}
            onChange={(tags) => patch({ tags })}
            onCreate={(text) => {
              const name = text.toLowerCase().replace(/\s+/g, "-");
              if (/^[\p{L}\p{N}][\p{L}\p{N}_\-.]*$/u.test(name)) patch({ tags: [...new Set([...ticket.tags, name])] });
              else toast.error("Tags dürfen nur Buchstaben, Ziffern, Punkt, Binde- und Unterstrich enthalten.");
            }}
            className="h-auto min-h-7 py-1"
            renderValue={() =>
              ticket.tags.length ? (
                <span className="flex flex-wrap gap-1">
                  {ticket.tags.map((t) => (
                    <TagChip key={t} name={t} />
                  ))}
                </span>
              ) : (
                <span className="text-ink-3">Keine Tags</span>
              )
            }
          />
        </Row>
        <Row label="Fällig am">
          <DateTimeField label="Fällig am" value={ticket.dueAt} disabled={closed} onCommit={(iso) => patch({ dueAt: iso })} />
        </Row>
      </section>
      {resolutionGuard.dialog}

      <TaskSection ticket={ticket} canWrite={canWriteTasks} />

      <ResolutionSection ticket={ticket} disabled={closed} onPatch={patch} />

      {ticket.survey ? (
        <SidebarSection name="survey" title="Zufriedenheit" testId="ticket-survey" summary={ticket.survey.rating ? <SatisfactionBadge rating={ticket.survey.rating} /> : "noch keine Bewertung"}>
          {ticket.survey.rating ? (
            <div className="space-y-1.5">
              <p className="flex flex-wrap items-center gap-2">
                <SatisfactionBadge rating={ticket.survey.rating} />
                <span className="text-[12px] text-ink-3">
                  {formatDateTime(ticket.survey.respondedAt)}
                  {ticket.survey.changed ? " · geändert" : ""}
                </span>
              </p>
              {ticket.survey.feedback ? <blockquote className="border-l-2 border-line-strong pl-2.5 text-ink-2 whitespace-pre-line wrap-anywhere">„{ticket.survey.feedback}“</blockquote> : null}
              <p className="text-[11px] text-ink-3">Nur intern sichtbar · {ticket.survey.channel === "PORTAL" ? "im Kundenportal" : "per E-Mail-Umfrage"}</p>
            </div>
          ) : (
            <p className="text-[12px] text-ink-3">
              Umfrage {ticket.survey.channel === "PORTAL" ? "im Kundenportal angezeigt" : "gesendet"} am {formatDateTime(ticket.survey.sentAt)} – noch keine Bewertung
              {new Date(ticket.survey.expiresAt) < new Date() ? " (abgelaufen)" : ""}.
            </p>
          )}
        </SidebarSection>
      ) : null}

      <SidebarSection name="followup" title="Wiedervorlage" summary={ticket.followUpAt ? `${formatDateTime(ticket.followUpAt)}${ticket.followUpNote ? ` · ${ticket.followUpNote}` : ""}` : "keine"}>
        {ticket.followUpAt ? (
          <div className="space-y-1.5">
            <DateTimeField label="Wiedervorlage am" value={ticket.followUpAt} disabled={closed} onCommit={(iso) => patch({ followUpAt: iso })} />
            <FollowUpNote key={ticket.followUpNote ?? "leer"} value={ticket.followUpNote} disabled={closed} onCommit={(followUpNote) => patch({ followUpNote })} />
            <Button variant="ghost" size="sm" className="-ml-1.5" disabled={closed} onClick={() => patch({ followUpAt: null, followUpNote: null })}>
              Wiedervorlage entfernen
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" disabled={closed} onClick={() => patch({ followUpAt: tomorrowNine() })}>
              Morgen 9 Uhr
            </Button>
            <Button size="sm" disabled={closed} onClick={() => patch({ followUpAt: inHours(72) })}>
              In 3 Tagen
            </Button>
            <Button size="sm" disabled={closed} onClick={() => patch({ followUpAt: inHours(168) })}>
              In 1 Woche
            </Button>
          </div>
        )}
      </SidebarSection>

      <SidebarSection
        name="links"
        title="Verknüpfte Tickets"
        summary={linkCount === 0 ? "keine" : `${linkCount}`}
        action={
          deleted ? null : (
            <Button variant="ghost" size="sm" className="h-6 px-1.5" onClick={onLink}>
              <Link2 /> Verknüpfen
            </Button>
          )
        }
      >
        {ticket.mergedInto ? (
          <p className="mb-1.5 text-ink-2">
            Zusammengeführt in{" "}
            <Link href={`/tickets/${ticket.mergedInto.number}`} className="font-medium text-accent hover:underline">
              #{ticket.mergedInto.number}
            </Link>
          </p>
        ) : null}
        {ticket.mergedFrom.map((m) => (
          <p key={m.id} className="mb-1 truncate text-ink-2">
            Enthält{" "}
            <Link href={`/tickets/${m.number}`} className="font-medium text-accent hover:underline">
              #{m.number}
            </Link>{" "}
            {m.subject}
          </p>
        ))}
        {ticket.links.length === 0 && !ticket.mergedInto && ticket.mergedFrom.length === 0 ? <p className="text-[12px] text-ink-3">Keine Verknüpfungen.</p> : null}
        <ul className="space-y-1">
          {ticket.links.map((link) => (
            <li key={link.id} className="group flex items-center gap-1.5">
              <span className="min-w-0 flex-1">
                <span className="block text-[11px] text-ink-3">{link.direction === "out" ? LINK_LABEL[link.type] : LINK_LABEL_INVERSE[link.type]}</span>
                <Link href={`/tickets/${link.ticket.number}`} className="block truncate hover:underline">
                  <span className="tnum text-accent">#{link.ticket.number}</span> {link.ticket.subject}
                </Link>
              </span>
              <StatusBadge status={link.ticket.status} />
              {deleted ? null : (
                <button type="button" onClick={() => unlink.mutate(link.id)} aria-label={`Verknüpfung zu Ticket ${link.ticket.number} entfernen`} className="rounded p-0.5 text-ink-3 opacity-0 group-hover:opacity-100 hover:bg-surface-2 hover:text-danger focus-visible:opacity-100">
                  <X className="size-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
      </SidebarSection>

      <section className="space-y-0.5 text-[12px] text-ink-3" aria-label="Verlaufsdaten">
        <p>
          Angelegt am {formatDateTime(ticket.createdAt)}
          {ticket.createdBy ? ` von ${ticket.createdBy.name}` : ""}
        </p>
        <p>Zuletzt geändert am {formatDateTime(ticket.updatedAt)}</p>
        {ticket.firstRespondedAt ? <p>Erste Antwort am {formatDateTime(ticket.firstRespondedAt)}</p> : null}
        {ticket.solvedAt ? <p>Gelöst am {formatDateTime(ticket.solvedAt)}</p> : null}
        {ticket.slaPolicy ? <p>SLA-Richtlinie: {ticket.slaPolicy.name}</p> : null}
      </section>
    </div>
  );
}
