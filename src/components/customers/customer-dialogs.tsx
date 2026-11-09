"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input, NativeSelect, Textarea } from "@/components/ui/input";
import { ErrorNote } from "@/components/ui/misc";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/overlays";
import type { ContractStatus, QuotaPeriod, RoundingMode } from "@/generated/prisma/enums";
import { apiFetch } from "@/lib/client/api";
import { useCan, useMeta, type OrganizationDto } from "@/lib/client/queries";
import { formatDateTime, localDayKey, parseMoneyToCents } from "@/lib/format";
import { CONTRACT_STATUS_LABEL, QUOTA_PERIOD_LABEL, ROUNDING_LABEL } from "@/lib/labels";
import { SALUTATION_LABEL, type LearnedGreeting } from "@/lib/greeting";
import { LANGUAGE_LABEL, type Lang } from "@/lib/language";
import type { ContactInput, ContractInput, OrganizationInput } from "@/modules/organizations/schemas";
import { cn } from "@/lib/utils";

const euro = (cents: number | null | undefined) => (cents == null ? "" : (cents / 100).toFixed(2).replace(".", ","));

export function invalidateCustomers(qc: ReturnType<typeof useQueryClient>) {
  void qc.invalidateQueries({ queryKey: ["organizations"] });
  void qc.invalidateQueries({ queryKey: ["organization"] });
  void qc.invalidateQueries({ queryKey: ["organization-options"] });
  void qc.invalidateQueries({ queryKey: ["meta"] });
}

// ───────────────────────────── Kunde ─────────────────────────────

function OrganizationForm({ onOpenChange, organization, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; organization?: OrganizationDto; onCreated?: (id: string) => void }) {
  const qc = useQueryClient();
  // Der Server setzt beides durch; die Felder werden hier nur passend gesperrt statt erst beim Speichern abgelehnt.
  const canEditRate = useCan("contract.write");
  const canEditIdentity = organization?.canEditIdentity ?? true;
  const initial = React.useCallback(
    () => ({
      name: organization?.name ?? "",
      customerNumber: organization?.customerNumber ?? "",
      phone: organization?.phone ?? "",
      website: organization?.website ?? "",
      address: organization?.address ?? "",
      domains: organization?.domains.join(", ") ?? "",
      rate: euro(organization?.defaultHourlyRateCents),
      notes: organization?.notes ?? "",
      technicalNotes: organization?.technicalNotes ?? "",
      isActive: organization?.isActive ?? true,
      isVip: organization?.isVip ?? false,
      surveyOptOut: organization?.surveyOptOut ?? false,
      defaultLanguage: organization?.defaultLanguage ?? "DE",
    }),
    [organization],
  );
  const [form, setForm] = React.useState(initial);
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((f) => ({ ...f, [key]: value }));

  const save = useMutation({
    mutationFn: () => {
      const rate = form.rate.trim() ? parseMoneyToCents(form.rate) : null;
      if (form.rate.trim() && rate === null) throw new Error("Der Stundensatz ist keine gültige Zahl.");
      const body: OrganizationInput = {
        name: form.name,
        customerNumber: form.customerNumber || null,
        phone: form.phone || null,
        website: form.website || null,
        address: form.address || null,
        domains: form.domains.split(/[,\s]+/).map((d) => d.trim().toLowerCase()).filter(Boolean),
        defaultHourlyRateCents: rate,
        notes: form.notes || null,
        technicalNotes: form.technicalNotes || null,
        isActive: form.isActive,
        isVip: form.isVip,
        surveyOptOut: form.surveyOptOut,
        defaultLanguage: form.defaultLanguage,
      };
      if (organization) {
        // Gesperrte Felder gar nicht erst mitsenden.
        const patch: Partial<OrganizationInput> = { ...body };
        if (!canEditRate) delete patch.defaultHourlyRateCents;
        if (!canEditIdentity) {
          delete patch.customerNumber;
          delete patch.domains;
        }
        return apiFetch<{ id: string }>(`/api/v1/organizations/${organization.id}`, { method: "PATCH", body: patch });
      }
      return apiFetch<{ id: string }>("/api/v1/organizations", { method: "POST", body: canEditRate ? body : { ...body, defaultHourlyRateCents: null } });
    },
    onSuccess: (result) => {
      invalidateCustomers(qc);
      toast.success(organization ? "Kunde gespeichert" : "Kunde angelegt");
      onOpenChange(false);
      if (!organization) onCreated?.(result.id);
    },
  });

  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" className="sm:col-span-2">
          <Input value={form.name} onChange={(e) => set("name", e.target.value)} required minLength={2} maxLength={200} autoFocus />
        </Field>
        <Field label="Kundennummer" hint={canEditIdentity ? "z. B. der Geschäftspartnercode aus SAP Business One" : "Nur mit Zugriff auf alle Kunden änderbar."}>
          <Input value={form.customerNumber} onChange={(e) => set("customerNumber", e.target.value)} maxLength={50} disabled={!canEditIdentity} />
        </Field>
        <Field label="Telefon">
          <Input value={form.phone} onChange={(e) => set("phone", e.target.value)} maxLength={50} />
        </Field>
        <Field label="Website">
          <Input value={form.website} onChange={(e) => set("website", e.target.value)} maxLength={200} />
        </Field>
        <Field label="Standard-Stundensatz (EUR)" hint={canEditRate ? "Gilt, wenn weder Vertrag noch Leistungsart einen Satz vorgeben." : "Stundensätze legen Administratoren fest."}>
          <Input value={form.rate} onChange={(e) => set("rate", e.target.value)} inputMode="decimal" placeholder={canEditRate ? "120,00" : "nicht festgelegt"} disabled={!canEditRate} />
        </Field>
        <Field label="Anschrift" className="sm:col-span-2">
          <Textarea value={form.address} onChange={(e) => set("address", e.target.value)} rows={2} maxLength={500} />
        </Field>
        <Field label="E-Mail-Domains" hint={canEditIdentity ? "Kommagetrennt. E-Mails von Absendern dieser Domains werden dem Kunden automatisch zugeordnet; unbekannte Absender werden dabei als Ansprechpartner angelegt." : "Nur mit Zugriff auf alle Kunden änderbar."} className="sm:col-span-2">
          <Input value={form.domains} onChange={(e) => set("domains", e.target.value)} placeholder="beispiel.de, beispiel.com" disabled={!canEditIdentity} />
        </Field>
        <Field label="Systemlandschaft" hint="SAP-Version, Datenbank, Schnittstellen, Zugangswege. Wird im Ticket neben der Unterhaltung angezeigt." className="sm:col-span-2">
          <Textarea value={form.technicalNotes} onChange={(e) => set("technicalNotes", e.target.value)} rows={4} maxLength={20000} />
        </Field>
        <Field label="Notizen" className="sm:col-span-2">
          <Textarea value={form.notes} onChange={(e) => set("notes", e.target.value)} rows={2} maxLength={5000} />
        </Field>
        <Field label="Sprache der Kundenkommunikation" hint="Standard für E-Mails (Vorlagen, Eingangsbestätigung, Umfrage, Betreff) und das Kundenportal – für Ansprechpartner ohne eigene Sprache.">
          <NativeSelect value={form.defaultLanguage} onChange={(e) => set("defaultLanguage", e.target.value as Lang)} aria-label="Sprache der Kundenkommunikation">
            <option value="DE">Deutsch</option>
            <option value="EN">Englisch</option>
          </NativeSelect>
        </Field>
      </div>
      <label className="flex items-center gap-2">
        <Checkbox checked={form.isVip} onChange={(e) => set("isVip", e.target.checked)} /> VIP-Kunde <span className="text-[12px] text-ink-3">(z. B. für Regeln: bevorzugte Zuweisung oder Priorität)</span>
      </label>
      <label className="flex items-center gap-2">
        <Checkbox checked={form.surveyOptOut} onChange={(e) => set("surveyOptOut", e.target.checked)} /> Keine Zufriedenheitsumfragen <span className="text-[12px] text-ink-3">(nach dem Lösen erhalten Ansprechpartner keine Umfrage)</span>
      </label>
      {organization ? (
        <label className="flex items-center gap-2">
          <Checkbox checked={form.isActive} onChange={(e) => set("isActive", e.target.checked)} /> Kunde ist aktiv
        </label>
      ) : null}
      <ErrorNote error={save.error} />
      <DialogFooter>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>Abbrechen</Button>
        <Button type="submit" variant="primary" disabled={save.isPending}>{organization ? "Kunde speichern" : "Kunde anlegen"}</Button>
      </DialogFooter>
    </form>
  );
}

export function OrganizationDialog(props: { open: boolean; onOpenChange: (o: boolean) => void; organization?: OrganizationDto; onCreated?: (id: string) => void }) {
  const { open, onOpenChange } = props;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={props.organization ? "Kunde bearbeiten" : "Neuer Kunde"} wide>
        <OrganizationForm {...props} />
      </DialogContent>
    </Dialog>
  );
}

// ───────────────────────────── Ansprechpartner ─────────────────────────────

type ContactDto = OrganizationDto["contacts"][number];

function ContactForm({ onOpenChange, organizationId, contact, defaultLanguage = "DE" }: { open: boolean; onOpenChange: (o: boolean) => void; organizationId: string; contact?: ContactDto; defaultLanguage?: Lang }) {
  const qc = useQueryClient();
  const initial = React.useCallback(
    () => ({
      salutation: (contact?.salutation ?? "") as "MR" | "MS" | "",
      firstName: contact?.firstName ?? "",
      lastName: contact?.lastName ?? "",
      email: contact?.email ?? "",
      phone: contact?.phone ?? "",
      mobile: contact?.mobile ?? "",
      position: contact?.position ?? "",
      notes: contact?.notes ?? "",
      isPrimary: contact?.isPrimary ?? false,
      isActive: contact?.isActive ?? true,
      portalAccess: contact?.portalAccess ?? false,
      portalSeesAllCompanyTickets: contact?.portalSeesAllCompanyTickets ?? false,
      language: (contact?.language ?? "") as Lang | "",
    }),
    [contact],
  );
  const [form, setForm] = React.useState(initial);
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((f) => ({ ...f, [key]: value }));
  // Anrede aus früheren Antworten an diesen Ansprechpartner (nur Vorschlag, übernommen wird mit einem Klick).
  const learned = useQuery({
    queryKey: ["contact-greeting", contact?.id],
    queryFn: () => apiFetch<LearnedGreeting>(`/api/v1/contacts/${contact!.id}/greeting-suggestion`),
    enabled: Boolean(contact),
    staleTime: 5 * 60_000,
  });
  const learnedText = learned.data ? (learned.data.greeting.DE ?? learned.data.greeting.EN) : null;
  const canInvite = useMeta().data?.invitationsAvailable ?? false;
  // Einladung anbieten, wenn der Zugang neu eingeschaltet wird (bzw. noch nie eingeladen wurde).
  const offerInvite = canInvite && form.portalAccess && Boolean(form.email.trim()) && form.isActive && (!contact?.portalAccess || !contact.portalInvitedAt);
  const [invite, setInvite] = React.useState(true);

  const save = useMutation({
    mutationFn: async () => {
      const body: ContactInput = {
        salutation: form.salutation || null,
        firstName: form.firstName || null,
        lastName: form.lastName,
        email: form.email || null,
        phone: form.phone || null,
        mobile: form.mobile || null,
        position: form.position || null,
        notes: form.notes || null,
        isPrimary: form.isPrimary,
        isActive: form.isActive,
        portalAccess: form.portalAccess,
        portalSeesAllCompanyTickets: form.portalAccess && form.portalSeesAllCompanyTickets,
        language: form.language || null,
      };
      const saved = contact ? await apiFetch<{ id: string }>(`/api/v1/contacts/${contact.id}`, { method: "PATCH", body }) : await apiFetch<{ id: string }>(`/api/v1/organizations/${organizationId}/contacts`, { method: "POST", body });
      if (offerInvite && invite) {
        // Gespeichert ist der Ansprechpartner in jedem Fall; scheitert nur die Einladung, lässt sie sich erneut senden.
        try {
          await apiFetch(`/api/v1/contacts/${contact?.id ?? saved.id}/portal-invite`, { method: "POST" });
          toast.success(`Einladung zum Kundenportal an ${form.email.trim()} gesendet`);
        } catch (err) {
          toast.error(`Gespeichert, Einladung nicht gesendet: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      return saved;
    },
    onSuccess: () => {
      invalidateCustomers(qc);
      toast.success(contact ? "Ansprechpartner gespeichert" : "Ansprechpartner angelegt");
      onOpenChange(false);
    },
  });

  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-3 sm:col-span-2 sm:grid-cols-[7.5rem_minmax(0,1fr)_minmax(0,1fr)]">
          <Field label="Anrede" hint="Für die Anrede in Antworten.">
            <NativeSelect value={form.salutation} onChange={(e) => set("salutation", e.target.value as "MR" | "MS" | "")} aria-label="Anrede">
              <option value="">Ohne</option>
              <option value="MS">Frau</option>
              <option value="MR">Herr</option>
            </NativeSelect>
          </Field>
          <Field label="Vorname">
            <Input value={form.firstName} onChange={(e) => set("firstName", e.target.value)} maxLength={100} autoFocus />
          </Field>
          <Field label="Nachname">
            <Input value={form.lastName} onChange={(e) => set("lastName", e.target.value)} required maxLength={100} />
          </Field>
          {learnedText || (learned.data?.salutation && !form.salutation) ? (
            <p className="text-[12px] text-ink-3 sm:col-span-3" data-testid="greeting-suggestion">
              {learnedText ? <>Bisher angesprochen mit „{learnedText.replace(/,$/, "")}“ ({learned.data!.basedOn} Antworten) – so beginnen auch neue Antworten. </> : null}
              {learned.data?.salutation && !form.salutation ? (
                <button type="button" className="font-medium text-accent hover:underline" onClick={() => set("salutation", learned.data!.salutation!)}>
                  Anrede „{SALUTATION_LABEL[learned.data.salutation]}“ übernehmen
                </button>
              ) : null}
            </p>
          ) : null}
        </div>
        <Field label="E-Mail" className="sm:col-span-2">
          <Input type="email" value={form.email} onChange={(e) => set("email", e.target.value)} maxLength={200} />
        </Field>
        <Field label="Telefon">
          <Input value={form.phone} onChange={(e) => set("phone", e.target.value)} maxLength={50} />
        </Field>
        <Field label="Mobil">
          <Input value={form.mobile} onChange={(e) => set("mobile", e.target.value)} maxLength={50} />
        </Field>
        <Field label="Funktion">
          <Input value={form.position} onChange={(e) => set("position", e.target.value)} maxLength={100} placeholder="z. B. IT-Leitung" />
        </Field>
        <Field label="Sprache" hint="Für E-Mails und das Kundenportal.">
          <NativeSelect value={form.language} onChange={(e) => set("language", e.target.value as Lang | "")} aria-label="Sprache des Ansprechpartners">
            <option value="">Wie der Kunde ({LANGUAGE_LABEL[defaultLanguage]})</option>
            <option value="DE">Deutsch</option>
            <option value="EN">Englisch</option>
          </NativeSelect>
        </Field>
        <Field label="Notizen" className="sm:col-span-2">
          <Textarea value={form.notes} onChange={(e) => set("notes", e.target.value)} rows={2} maxLength={2000} />
        </Field>
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-1.5">
        <label className="flex items-center gap-2">
          <Checkbox checked={form.isPrimary} onChange={(e) => set("isPrimary", e.target.checked)} /> Hauptansprechpartner
        </label>
        {contact ? (
          <label className="flex items-center gap-2">
            <Checkbox checked={form.isActive} onChange={(e) => set("isActive", e.target.checked)} /> Aktiv
          </label>
        ) : null}
      </div>
      <fieldset className="rounded-md border border-line px-3 py-2.5">
        <legend className="px-1 text-[12px] font-medium text-ink-2">Kundenportal</legend>
        <div className="space-y-1.5">
          <label className="flex items-center gap-2">
            <Checkbox checked={form.portalAccess} onChange={(e) => set("portalAccess", e.target.checked)} /> Zugang zum Kundenportal
          </label>
          <label className={cn("flex items-center gap-2", !form.portalAccess && "text-ink-3")}>
            <Checkbox checked={form.portalAccess && form.portalSeesAllCompanyTickets} disabled={!form.portalAccess} onChange={(e) => set("portalSeesAllCompanyTickets", e.target.checked)} /> Sieht alle Tickets der Firma
          </label>
          <p className="text-[12px] text-ink-3">
            Anmeldung mit dem Microsoft-Geschäftskonto zur obigen E-Mail-Adresse oder per Anmeldelink an diese Adresse. Ohne „alle Tickets“ sieht der Ansprechpartner nur seine eigenen.
            {contact?.portalAccess ? (contact.portalLastLoginAt ? ` Zuletzt angemeldet: ${formatDateTime(contact.portalLastLoginAt)}.` : " Noch nicht angemeldet.") : null}
          </p>
          {offerInvite ? (
            <label className="flex items-center gap-2 pt-1">
              <Checkbox checked={invite} onChange={(e) => setInvite(e.target.checked)} /> Einladung per E-Mail senden (mit Anmeldelink, 7 Tage gültig)
            </label>
          ) : null}
          {contact?.portalLinked && form.email.trim().toLowerCase() !== (contact.email ?? "").toLowerCase() ? (
            <p className="text-[12px] text-warn">Mit der neuen E-Mail-Adresse wird die Verknüpfung mit dem bisherigen Microsoft-Konto aufgehoben.</p>
          ) : null}
        </div>
      </fieldset>
      <ErrorNote error={save.error} />
      <DialogFooter>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>Abbrechen</Button>
        <Button type="submit" variant="primary" disabled={save.isPending}>{contact ? "Ansprechpartner speichern" : "Ansprechpartner anlegen"}</Button>
      </DialogFooter>
    </form>
  );
}

export function ContactDialog(props: { open: boolean; onOpenChange: (o: boolean) => void; organizationId: string; contact?: ContactDto; defaultLanguage?: Lang }) {
  const { open, onOpenChange } = props;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={props.contact ? "Ansprechpartner bearbeiten" : "Neuer Ansprechpartner"}>
        <ContactForm {...props} />
      </DialogContent>
    </Dialog>
  );
}

// ───────────────────────────── Supportvertrag ─────────────────────────────

type ContractDto = OrganizationDto["contracts"][number];

function ContractForm({ onOpenChange, organizationId, contract }: { open: boolean; onOpenChange: (o: boolean) => void; organizationId: string; contract?: ContractDto }) {
  const qc = useQueryClient();
  const meta = useMeta();
  const initial = React.useCallback(
    () => ({
      name: contract?.name ?? "",
      contractNumber: contract?.contractNumber ?? "",
      status: (contract?.status ?? "ACTIVE") as ContractStatus,
      validFrom: contract?.validFrom ?? localDayKey(),
      validTo: contract?.validTo ?? "",
      slaPolicyId: contract?.slaPolicy?.id ?? "",
      rate: euro(contract?.hourlyRateCents) || "",
      includedHours: contract?.includedMinutes != null ? String(contract.includedMinutes / 60).replace(".", ",") : "",
      quotaPeriod: (contract?.quotaPeriod ?? "NONE") as QuotaPeriod,
      roundingMode: (contract?.roundingMode ?? "UP") as RoundingMode,
      roundingIncrementMinutes: String(contract?.roundingIncrementMinutes ?? 15),
      minimumMinutes: String(contract?.minimumMinutes ?? 0),
      isDefault: contract?.isDefault ?? false,
      notes: contract?.notes ?? "",
      rates: Object.fromEntries(contract?.rates.map((r) => [r.serviceTypeId, euro(r.hourlyRateCents)]) ?? []) as Record<string, string>,
    }),
    [contract],
  );
  const [form, setForm] = React.useState(initial);
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((f) => ({ ...f, [key]: value }));

  const save = useMutation({
    mutationFn: () => {
      const rate = parseMoneyToCents(form.rate);
      if (rate === null) throw new Error("Bitte einen gültigen Stundensatz angeben.");
      const hours = form.includedHours.trim() ? Number(form.includedHours.replace(",", ".")) : null;
      if (hours !== null && (!Number.isFinite(hours) || hours < 0)) throw new Error("Das Kontingent ist keine gültige Stundenzahl.");
      // Ein Kontingent braucht beides. Nur eine der Angaben würde sonst stillschweigend verworfen.
      if (hours !== null && hours > 0 && form.quotaPeriod === "NONE") throw new Error("Bitte zur Stundenzahl auch die Periode des Kontingents wählen – oder das Feld „Enthaltene Stunden“ leeren.");
      if ((hours === null || hours === 0) && form.quotaPeriod !== "NONE") throw new Error("Bitte die enthaltenen Stunden angeben – oder die Periode auf „Kein Kontingent“ stellen.");
      const hasQuota = hours !== null && hours > 0 && form.quotaPeriod !== "NONE";
      const rates: { serviceTypeId: string; hourlyRateCents: number }[] = [];
      for (const [serviceTypeId, text] of Object.entries(form.rates)) {
        if (!text.trim()) continue;
        const cents = parseMoneyToCents(text);
        if (cents === null) throw new Error("Ein Satz je Leistungsart ist keine gültige Zahl.");
        rates.push({ serviceTypeId, hourlyRateCents: cents });
      }
      const body: ContractInput = {
        name: form.name,
        contractNumber: form.contractNumber || null,
        status: form.status,
        validFrom: form.validFrom,
        validTo: form.validTo || null,
        slaPolicyId: form.slaPolicyId || null,
        hourlyRateCents: rate,
        includedMinutes: hasQuota ? Math.round(hours * 60) : null,
        quotaPeriod: hasQuota ? form.quotaPeriod : "NONE",
        roundingMode: form.roundingMode,
        roundingIncrementMinutes: Number(form.roundingIncrementMinutes) || 15,
        minimumMinutes: Number(form.minimumMinutes) || 0,
        isDefault: form.isDefault && form.status === "ACTIVE",
        notes: form.notes || null,
        rates,
      };
      return contract ? apiFetch(`/api/v1/contracts/${contract.id}`, { method: "PUT", body }) : apiFetch(`/api/v1/organizations/${organizationId}/contracts`, { method: "POST", body });
    },
    onSuccess: () => {
      invalidateCustomers(qc);
      toast.success(contract ? "Vertrag gespeichert" : "Vertrag angelegt");
      onOpenChange(false);
    },
  });

  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Bezeichnung" className="sm:col-span-2">
          <Input value={form.name} onChange={(e) => set("name", e.target.value)} required minLength={2} maxLength={200} autoFocus />
        </Field>
        <Field label="Vertragsnummer">
          <Input value={form.contractNumber} onChange={(e) => set("contractNumber", e.target.value)} maxLength={50} />
        </Field>
        <Field label="Gültig ab">
          <Input type="date" value={form.validFrom} onChange={(e) => set("validFrom", e.target.value)} required />
        </Field>
        <Field label="Gültig bis">
          <Input type="date" value={form.validTo} onChange={(e) => set("validTo", e.target.value)} />
        </Field>
        <Field label="Status">
          <NativeSelect value={form.status} onChange={(e) => set("status", e.target.value as ContractStatus)}>
            {(["ACTIVE", "ENDED"] as ContractStatus[]).map((s) => (
              <option key={s} value={s}>{CONTRACT_STATUS_LABEL[s]}</option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="SLA-Richtlinie" hint="Ohne Auswahl gilt die Standard-Richtlinie.">
          <NativeSelect value={form.slaPolicyId} onChange={(e) => set("slaPolicyId", e.target.value)}>
            <option value="">Standard-Richtlinie</option>
            {meta.data?.slaPolicies.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Stundensatz (EUR)">
          <Input value={form.rate} onChange={(e) => set("rate", e.target.value)} required inputMode="decimal" placeholder="125,00" />
        </Field>
      </div>

      <fieldset className="grid gap-3 sm:grid-cols-3">
        <legend className="mb-2 font-semibold">Kontingent und Abrechnung</legend>
        <Field label="Enthaltene Stunden" hint="Leer lassen für Abrechnung rein nach Aufwand.">
          <Input value={form.includedHours} onChange={(e) => set("includedHours", e.target.value)} inputMode="decimal" placeholder="10" />
        </Field>
        <Field label="Periode">
          <NativeSelect value={form.quotaPeriod} onChange={(e) => set("quotaPeriod", e.target.value as QuotaPeriod)}>
            {(Object.keys(QUOTA_PERIOD_LABEL) as QuotaPeriod[]).map((p) => (
              <option key={p} value={p}>{QUOTA_PERIOD_LABEL[p]}</option>
            ))}
          </NativeSelect>
        </Field>
        <div />
        <Field label="Rundung">
          <NativeSelect value={form.roundingMode} onChange={(e) => set("roundingMode", e.target.value as RoundingMode)}>
            {(Object.keys(ROUNDING_LABEL) as RoundingMode[]).map((m) => (
              <option key={m} value={m}>{ROUNDING_LABEL[m]}</option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Takt (Minuten)">
          <Input type="number" min={1} max={240} value={form.roundingIncrementMinutes} onChange={(e) => set("roundingIncrementMinutes", e.target.value)} />
        </Field>
        <Field label="Mindestdauer je Buchung (Min.)">
          <Input type="number" min={0} max={480} value={form.minimumMinutes} onChange={(e) => set("minimumMinutes", e.target.value)} />
        </Field>
      </fieldset>

      <fieldset>
        <legend className="mb-1 font-semibold">Abweichende Sätze je Leistungsart</legend>
        <p className="mb-2 text-[12px] text-ink-3">Leere Felder verwenden den Stundensatz des Vertrags.</p>
        <div className="grid gap-2 sm:grid-cols-3">
          {meta.data?.serviceTypes.map((st) => (
            <Field key={st.id} label={st.name}>
              <Input value={form.rates[st.id] ?? ""} onChange={(e) => set("rates", { ...form.rates, [st.id]: e.target.value })} inputMode="decimal" placeholder={form.rate || "Satz"} />
            </Field>
          ))}
        </div>
      </fieldset>

      <Field label="Notizen">
        <Textarea value={form.notes} onChange={(e) => set("notes", e.target.value)} rows={2} maxLength={5000} />
      </Field>
      <label className="flex items-center gap-2">
        <Checkbox checked={form.isDefault} onChange={(e) => set("isDefault", e.target.checked)} disabled={form.status !== "ACTIVE"} /> Standardvertrag für neue Tickets dieses Kunden
      </label>
      <ErrorNote error={save.error} />
      <DialogFooter>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>Abbrechen</Button>
        <Button type="submit" variant="primary" disabled={save.isPending}>{contract ? "Vertrag speichern" : "Vertrag anlegen"}</Button>
      </DialogFooter>
    </form>
  );
}

export function ContractDialog(props: { open: boolean; onOpenChange: (o: boolean) => void; organizationId: string; contract?: ContractDto }) {
  const { open, onOpenChange } = props;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={props.contract ? "Supportvertrag bearbeiten" : "Neuer Supportvertrag"} wide>
        <ContractForm {...props} />
      </DialogContent>
    </Dialog>
  );
}
