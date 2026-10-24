"use client";

import { CircleCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import * as React from "react";
import { Picker } from "@/components/common/picker";
import { TicketSearch } from "@/components/tickets/ticket-dialogs";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input, Label } from "@/components/ui/input";
import { ErrorNote } from "@/components/ui/misc";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/overlays";
import { useAssignMail, useIgnoreMail, type AssignResultDto, type MailMessageDto } from "@/lib/client/mail";
import { useCan, useMeta, useOrganizationOptions, type TicketListItemDto } from "@/lib/client/queries";
import { formatAddress, splitDisplayName } from "@/lib/mail-ui";
import type { AssignMailInput } from "@/modules/mail/schemas";

/** Ergebnis einer Zuordnung: Die E-Mail ist jetzt Teil eines Tickets – die Oberfläche bietet an, es zu öffnen. */
function AssignedNote({ result, onClose }: { result: AssignResultDto; onClose: () => void }) {
  const router = useRouter();
  return (
    <div>
      <p className="flex items-start gap-2" role="status">
        <CircleCheck className="mt-0.5 size-4 shrink-0 text-ok" aria-hidden />
        <span>
          {result.createdTicket ? (
            <>
              <strong className="font-semibold">Ticket #{result.ticketNumber} wurde angelegt.</strong> Die E-Mail ist seine erste Nachricht; ihre Anhänge wurden übernommen.
            </>
          ) : (
            <>
              <strong className="font-semibold">Die E-Mail gehört jetzt zu Ticket #{result.ticketNumber}.</strong> Sie steht dort als Kundennachricht im Verlauf.
            </>
          )}
        </span>
      </p>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Schließen
        </Button>
        <Button variant="primary" autoFocus onClick={() => router.push(`/tickets/${result.ticketNumber}`)}>
          Ticket #{result.ticketNumber} öffnen
        </Button>
      </DialogFooter>
    </div>
  );
}

type ContactMode = "existing" | "new" | "none";

function AssignCustomerForm({ message, onClose }: { message: MailMessageDto; onClose: () => void }) {
  const meta = useMeta();
  const canWriteCustomer = useCan("customer.write");
  const assign = useAssignMail();
  // Weiterleitung eines Mitarbeiters mit bestätigtem Absender: zugeordnet wird der ursprüngliche Absender (vorbelegt).
  const forwarded = message.forwardOrigin?.assignable && message.forwardOrigin.from ? message.forwardOrigin.from : null;
  const senderInfo = forwarded ?? message.from;
  const sender = senderInfo.address;
  const hints = message.suggestions;
  const activeMatches = hints?.organizations.filter((o) => o.isActive) ?? [];
  // Genau ein passender aktiver Kunde: vorbelegen. Mehrere oder keiner: bewusst wählen lassen.
  const [organizationId, setOrganizationId] = React.useState<string | null>(activeMatches.length === 1 ? activeMatches[0]!.id : null);
  const options = useOrganizationOptions(organizationId);
  const sameAddress = options.data?.contacts.find((c) => c.email?.toLowerCase() === sender.toLowerCase()) ?? null;
  const [modeChoice, setModeChoice] = React.useState<ContactMode | null>(null);
  const [contactChoice, setContactChoice] = React.useState<string | null>(null);
  const initialName = React.useMemo(() => splitDisplayName(senderInfo.name, sender), [senderInfo.name, sender]);
  const [firstName, setFirstName] = React.useState(initialName.firstName ?? "");
  const [lastName, setLastName] = React.useState(initialName.lastName);
  const [addDomain, setAddDomain] = React.useState(false);

  // Vorgabe: der Ansprechpartner mit der Absenderadresse, falls es ihn beim Kunden gibt – sonst den Absender neu anlegen.
  const mode: ContactMode = modeChoice ?? (sameAddress ? "existing" : canWriteCustomer ? "new" : "none");
  const contactId = contactChoice ?? sameAddress?.id ?? null;
  const selectOrganization = (id: string | null) => {
    setOrganizationId(id);
    setModeChoice(null);
    setContactChoice(null);
    setAddDomain(false);
    assign.reset();
  };

  const domain = hints?.senderDomain ?? "";
  const domainOwner = hints?.organizations.find((o) => o.match === "domain") ?? null;
  const organizationName = meta.data?.organizations.find((o) => o.id === organizationId)?.name ?? "";
  const domainOffer = Boolean(hints && organizationId && canWriteCustomer && !hints.senderDomainIsPublic && !domainOwner);

  const organizationOptions = (meta.data?.organizations ?? []).map((o) => {
    const match = activeMatches.find((m) => m.id === o.id);
    return { value: o.id, label: o.name, hint: match ? (match.match === "contact" ? "Absender ist hier Ansprechpartner" : `Domain ${domain} ist hier hinterlegt`) : undefined };
  });
  // Passende Kunden zuerst.
  organizationOptions.sort((a, b) => Number(Boolean(b.hint)) - Number(Boolean(a.hint)));

  const canSubmit = Boolean(organizationId) && !assign.isPending && (mode !== "new" || lastName.trim().length > 0) && (mode !== "existing" || Boolean(contactId));

  const submit = () => {
    if (!organizationId || !canSubmit) return;
    const input: AssignMailInput = {
      organizationId,
      ...(mode === "existing" && contactId ? { contactId } : {}),
      ...(mode === "new" ? { newContact: { firstName: firstName.trim() || null, lastName: lastName.trim() } } : {}),
      ...(domainOffer && addDomain ? { addDomain: true } : {}),
    };
    assign.mutate({ id: message.id, input });
  };

  if (assign.data) return <AssignedNote result={assign.data} onClose={onClose} />;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="space-y-4"
    >
      <p className="rounded-md bg-surface-2 px-3 py-2 text-[12px] text-ink-2 wrap-anywhere">
        E-Mail von <span className="font-medium text-ink">{formatAddress(senderInfo)}</span>
        {forwarded && message.forwardOrigin ? <> (weitergeleitet von {message.forwardOrigin.staffName})</> : null}: {message.forwardOrigin?.assignable ? (message.forwardOrigin.subject ?? message.subject) : message.subject || "(Kein Betreff)"}
      </p>

      <div>
        <Label>Kunde</Label>
        <Picker label="Kunde" placeholder="Kunde auswählen" searchPlaceholder="Kunde suchen …" options={organizationOptions} value={organizationId} onChange={selectOrganization} />
        {hints?.organizations.some((o) => !o.isActive) ? <p className="mt-1 text-[12px] text-ink-3">Der Absender passt auch zu einem deaktivierten Kunden ({hints.organizations.filter((o) => !o.isActive).map((o) => o.name).join(", ")}). Deaktivierte Kunden stehen nicht zur Wahl.</p> : null}
      </div>

      {organizationId ? (
        <fieldset>
          <legend className="mb-1.5 text-[12px] font-medium text-ink-2">Ansprechpartner des Tickets</legend>
          <div className="space-y-2">
            {canWriteCustomer && !sameAddress ? (
              <div>
                <label className="flex items-center gap-2">
                  <input type="radio" name="contact-mode" className="accent-(--accent)" checked={mode === "new"} onChange={() => setModeChoice("new")} /> Absender als neuen Ansprechpartner anlegen
                </label>
                {mode === "new" ? (
                  <div className="mt-2 ml-5 grid gap-3 sm:grid-cols-2">
                    <Field label="Vorname">
                      <Input value={firstName} onChange={(e) => setFirstName(e.target.value)} maxLength={100} />
                    </Field>
                    <Field label="Nachname">
                      <Input value={lastName} onChange={(e) => setLastName(e.target.value)} required maxLength={100} />
                    </Field>
                    <p className="text-[12px] text-ink-3 sm:col-span-2 wrap-anywhere">E-Mail-Adresse: {sender}. Künftige E-Mails von dieser Adresse werden dem Kunden automatisch zugeordnet.</p>
                  </div>
                ) : null}
              </div>
            ) : null}
            {(options.data?.contacts.length ?? 0) > 0 ? (
              <div>
                <label className="flex items-center gap-2">
                  <input type="radio" name="contact-mode" className="accent-(--accent)" checked={mode === "existing"} onChange={() => setModeChoice("existing")} /> Vorhandenen Ansprechpartner verwenden
                </label>
                {mode === "existing" ? (
                  <div className="mt-2 ml-5">
                    <Picker
                      label="Ansprechpartner"
                      placeholder="Ansprechpartner auswählen"
                      options={options.data?.contacts.map((c) => ({ value: c.id, label: c.name, hint: c.email ?? undefined })) ?? []}
                      value={contactId}
                      onChange={(v) => setContactChoice(v)}
                    />
                    {sameAddress && contactId === sameAddress.id ? <p className="mt-1 text-[12px] text-ink-3">Dieser Ansprechpartner trägt die Adresse des Absenders.</p> : null}
                  </div>
                ) : null}
              </div>
            ) : null}
            <label className="flex items-center gap-2">
              <input type="radio" name="contact-mode" className="accent-(--accent)" checked={mode === "none"} onChange={() => setModeChoice("none")} /> Ohne Ansprechpartner
            </label>
          </div>
        </fieldset>
      ) : null}

      {organizationId && hints ? (
        domainOffer ? (
          <div>
            <label className="flex items-start gap-2">
              <Checkbox className="mt-[3px]" checked={addDomain} onChange={(e) => setAddDomain(e.target.checked)} />
              <span>
                Domain <span className="font-medium">{domain}</span> beim Kunden hinterlegen
              </span>
            </label>
            <p className="mt-1 ml-[22px] text-[12px] text-ink-3">
              Künftige E-Mails von Absendern dieser Domain werden dann automatisch {organizationName ? `„${organizationName}“` : "diesem Kunden"} zugeordnet: Es entsteht sofort ein Ticket, und noch unbekannte Absender werden als Ansprechpartner angelegt.
            </p>
          </div>
        ) : hints.senderDomainIsPublic ? (
          <p className="text-[12px] text-ink-3">{domain} ist die Domain eines öffentlichen E-Mail-Anbieters und kann keinem Kunden hinterlegt werden. Zugeordnet wird künftig über die Adresse des Ansprechpartners.</p>
        ) : domainOwner && domainOwner.id !== organizationId ? (
          <p className="text-[12px] text-ink-3">
            Die Domain {domain} ist bereits beim Kunden „{domainOwner.name}“ hinterlegt und kann keinem zweiten Kunden zugeordnet werden.
          </p>
        ) : domainOwner ? (
          <p className="text-[12px] text-ink-3">Die Domain {domain} ist bei diesem Kunden bereits hinterlegt.</p>
        ) : null
      ) : null}

      <ErrorNote error={assign.error} />
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Abbrechen
        </Button>
        <Button type="submit" variant="primary" disabled={!canSubmit}>
          {assign.isPending ? "Wird zugeordnet …" : "Zuordnen und Ticket anlegen"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** „Kunde zuordnen“: Aus der E-Mail entsteht ein neues Ticket für den gewählten Kunden. */
export function AssignCustomerDialog({ message, open, onOpenChange }: { message: MailMessageDto; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="E-Mail einem Kunden zuordnen" description="Aus der E-Mail entsteht ein neues Ticket für den gewählten Kunden – mit dem Betreff der E-Mail und ihrem Text als erster Nachricht.">
        <AssignCustomerForm message={message} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function AssignTicketForm({ message, onClose }: { message: MailMessageDto; onClose: () => void }) {
  const [target, setTarget] = React.useState<TicketListItemDto | null>(null);
  const assign = useAssignMail();
  if (assign.data) return <AssignedNote result={assign.data} onClose={onClose} />;
  const closed = target?.status === "CLOSED";
  return (
    <>
      <div className="space-y-3">
        <p className="rounded-md bg-surface-2 px-3 py-2 text-[12px] text-ink-2 wrap-anywhere">
          E-Mail von <span className="font-medium text-ink">{formatAddress(message.from)}</span>: {message.subject || "(Kein Betreff)"}
        </p>
        <TicketSearch selected={target} onSelect={(t) => { setTarget(t); assign.reset(); }} />
        {closed ? <p className="text-[12px] text-danger">Ticket #{target.number} ist geschlossen. Ordnen Sie die E-Mail stattdessen dem Kunden zu – daraus entsteht ein neues Ticket.</p> : null}
        <ErrorNote error={assign.error} />
      </div>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Abbrechen
        </Button>
        <Button variant="primary" disabled={!target || closed || assign.isPending} onClick={() => target && assign.mutate({ id: message.id, input: { ticketId: target.id } })}>
          {assign.isPending ? "Wird zugeordnet …" : target ? `Ticket #${target.number} zuordnen` : "Zuordnen"}
        </Button>
      </DialogFooter>
    </>
  );
}

/** „Bestehendem Ticket zuordnen“: Die E-Mail wird Kundennachricht des gewählten Tickets. */
export function AssignTicketDialog({ message, open, onOpenChange }: { message: MailMessageDto; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="E-Mail einem Ticket zuordnen" description="Die E-Mail wird als Kundennachricht in das gewählte Ticket übernommen; ihre Anhänge kommen mit.">
        <AssignTicketForm message={message} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function IgnoreForm({ message, onClose, onIgnored }: { message: MailMessageDto; onClose: () => void; onIgnored: () => void }) {
  const [reason, setReason] = React.useState("");
  const ignore = useIgnoreMail();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        ignore.mutate({ id: message.id, reason: reason.trim() || undefined }, { onSuccess: onIgnored });
      }}
      className="space-y-3"
    >
      <Field label="Grund (optional)" hint="Erscheint in der Liste „Aussortiert“ und im Audit-Log.">
        <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="z. B. Werbung" autoFocus />
      </Field>
      <ErrorNote error={ignore.error} />
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Abbrechen
        </Button>
        <Button type="submit" variant="primary" disabled={ignore.isPending}>
          Aussortieren
        </Button>
      </DialogFooter>
    </form>
  );
}

/** „Aussortieren“: kein Ticket; die E-Mail bleibt im Postfach und lässt sich später erneut verarbeiten. */
export function IgnoreDialog({ message, open, onOpenChange, onIgnored }: { message: MailMessageDto; open: boolean; onOpenChange: (open: boolean) => void; onIgnored: () => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="E-Mail aussortieren" description="Es entsteht kein Ticket. Die E-Mail bleibt im Postfach unverändert und steht unter „Aussortiert“; dort lässt sie sich erneut verarbeiten.">
        <IgnoreForm message={message} onClose={() => onOpenChange(false)} onIgnored={onIgnored} />
      </DialogContent>
    </Dialog>
  );
}
