import type { Prisma } from "@/generated/prisma/client";
import type { Ctx } from "@/lib/context";
import { inTransaction, prisma, withAdvisoryLock } from "@/lib/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { decryptSecret } from "@/lib/secret-box";
import { audit, diffFields } from "@/modules/audit/audit";
import { storage } from "@/modules/attachments/storage";
import { logoFieldsOnDomainChange } from "@/modules/logos/service";
import { describeLexwareError, LexwareClient } from "./client";
import { mapLexwareContact, nameKey, type MappedCustomer } from "./mapping";

/**
 * Kundenabgleich Lexware Office → ServiceDesk (nur lesend gegenüber Lexware).
 *
 * Ablauf je Lauf (Datenbanksperre: nie zwei Läufe gleichzeitig):
 *   alle Seiten von GET /v1/contacts?customer=true nacheinander holen; je Kontakt in eigener Transaktion
 *     ├─ Privatperson, ungültig, ohne Namen ─────────────────────────────► übersprungen
 *     ├─ verknüpft (Organization.lexwareId) ─────────────────────────────► aktualisieren
 *     ├─ nicht verknüpft, archiviert ────────────────────────────────────► übersprungen (nie neu anlegen)
 *     ├─ nicht verknüpft: eindeutiger Treffer über Kundennummer, sonst
 *     │  über den Firmennamen (ohne Groß-/Kleinschreibung) ─────────────► verknüpfen und aktualisieren
 *     └─ sonst ──────────────────────────────────────────────────────────► neu anlegen
 * Ein Fehler bei einem Kontakt bricht den Lauf nicht ab; ein Fehler beim Abruf einer Seite schon (bereits
 * verarbeitete Seiten bleiben übernommen – der Abgleich ist idempotent). Regeln im Einzelnen: docs/LEXWARE.md.
 */

export const LEXWARE_SETTINGS_ID = "default";
/** Zweck des verschlüsselten API-Schlüssels (zusätzliche authentifizierte Angabe bei AES-GCM). */
export const LEXWARE_KEY_PURPOSE = "lexware.apiKey";
const MAX_ISSUES = 100;

export type LexwareSyncTrigger = "manual" | "schedule";

export type LexwareSyncCounts = {
  /** Kontakte in Lexware mit Kundenrolle (alle Seiten). */
  fetched: number;
  created: number;
  updated: number;
  unchanged: number;
  skipped: number;
  /** Verknüpfte Kunden, die wegen Archivierung in Lexware deaktiviert wurden. */
  archived: number;
  errors: number;
  contactsCreated: number;
  contactsUpdated: number;
  contactsSkipped: number;
  domainsAdded: number;
  /** Domains und Ansprechpartner, die bereits einem anderen Kunden gehören. */
  conflicts: number;
  /** In Lexware gelöschte Kunden ohne Tickets, Zeiten und Verträge: im ServiceDesk gelöscht. */
  deleted?: number;
  /** In Lexware gelöschte Kunden mit Verlauf: deaktiviert (Tickets und Zeiten bleiben erhalten). */
  removedDeactivated?: number;
};

export type LexwareIssue = { lexwareId: string | null; name: string | null; message: string };

export type LexwareRunResult = {
  ok: boolean;
  trigger: LexwareSyncTrigger;
  counts: LexwareSyncCounts;
  /** Höchstens 100 Hinweise (Konflikte, übersprungene Einträge, Fehler). */
  issues: LexwareIssue[];
  /** Weitere Hinweise, die nicht mehr in die Liste passten. */
  moreIssues: number;
  pages: number;
  error: string | null;
};

export type LexwareSyncOutcome = { state: "ok" | "failed"; result: LexwareRunResult } | { state: "busy" } | { state: "disabled"; reason: string };

export function emptyCounts(): LexwareSyncCounts {
  return { fetched: 0, created: 0, updated: 0, unchanged: 0, skipped: 0, archived: 0, errors: 0, contactsCreated: 0, contactsUpdated: 0, contactsSkipped: 0, domainsAdded: 0, conflicts: 0, deleted: 0, removedDeactivated: 0 };
}

class RunState {
  readonly counts = emptyCounts();
  /** Alle Lexware-IDs dieses Laufs (auch übersprungene) – Grundlage für „in Lexware gelöscht“. */
  readonly seen = new Set<string>();
  readonly issues: LexwareIssue[] = [];
  moreIssues = 0;

  issue(lexwareId: string | null, name: string | null, message: string): void {
    if (this.issues.length < MAX_ISSUES) this.issues.push({ lexwareId, name, message });
    else this.moreIssues++;
  }
}

const ORG_FIELDS = ["name", "customerNumber", "domains", "phone", "address", "isActive"] as const;
const CONTACT_FIELDS = ["salutation", "firstName", "lastName", "phone"] as const;

type OrgRow = { id: string; name: string; customerNumber: string | null; domains: string[]; phone: string | null; address: string | null; isActive: boolean; lexwareId: string | null; lexwareCustomerNumber: string | null; lexwareVersion: number | null; lexwareArchived: boolean; logoSource: "FETCHED" | "UPLOADED" | null; logoAutoFetch: boolean };
const orgSelect = { id: true, name: true, customerNumber: true, domains: true, phone: true, address: true, isActive: true, lexwareId: true, lexwareCustomerNumber: true, lexwareVersion: true, lexwareArchived: true, logoSource: true, logoAutoFetch: true } as const;

/** Erster Abgleich: vorhandenen, noch nicht verknüpften Kunden finden – über die Kundennummer, sonst den Namen. */
async function findMatch(tx: Prisma.TransactionClient, customer: MappedCustomer, run: RunState): Promise<OrgRow | null> {
  if (customer.customerNumber) {
    const byNumber = await tx.organization.findMany({ where: { customerNumber: { equals: customer.customerNumber, mode: "insensitive" } }, select: orgSelect, take: 2 });
    if (byNumber.length === 1 && !byNumber[0]!.lexwareId) return byNumber[0]!;
  }
  const key = nameKey(customer.name);
  const ids = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Organization" WHERE "lexwareId" IS NULL AND lower(regexp_replace(btrim(name), '\\s+', ' ', 'g')) = ${key} LIMIT 2`;
  if (ids.length === 1) return tx.organization.findUnique({ where: { id: ids[0]!.id }, select: orgSelect });
  if (ids.length > 1) run.issue(customer.lexwareId, customer.name, "Mehrere vorhandene Kunden tragen diesen Namen – nicht verknüpft, sondern neu angelegt. Bitte bei Bedarf zusammenführen bzw. die Kundennummer hinterlegen.");
  return null;
}

/** Kundennummer, die noch keinem anderen Kunden gehört – sonst `null` mit Hinweis. */
async function freeCustomerNumber(tx: Prisma.TransactionClient, number: string, exceptId: string | null, customer: MappedCustomer, run: RunState): Promise<string | null> {
  const taken = await tx.organization.findFirst({ where: { customerNumber: { equals: number, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { name: true } });
  if (!taken) return number;
  run.counts.conflicts++;
  run.issue(customer.lexwareId, customer.name, `Kundennummer ${number} gehört bereits dem Kunden „${taken.name}“ – nicht übernommen.`);
  return null;
}

/** Domains, die noch bei keinem anderen Kunden hinterlegt sind (keine Domain wird einem anderen Kunden weggenommen). */
async function addableDomains(tx: Prisma.TransactionClient, customer: MappedCustomer, current: string[], exceptId: string | null, run: RunState): Promise<string[]> {
  const result = [...current];
  for (const domain of customer.domains) {
    if (result.includes(domain)) continue;
    if (result.length >= 20) {
      run.issue(customer.lexwareId, customer.name, `Domain ${domain} nicht übernommen: Der Kunde hat bereits 20 Domains.`);
      continue;
    }
    const other = await tx.organization.findFirst({ where: { domains: { has: domain }, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { name: true } });
    if (other) {
      run.counts.conflicts++;
      run.issue(customer.lexwareId, customer.name, `Domain ${domain} ist bereits beim Kunden „${other.name}“ hinterlegt – nicht übernommen.`);
      continue;
    }
    result.push(domain);
  }
  return result;
}

async function syncContacts(tx: Prisma.TransactionClient, ctx: Ctx, organizationId: string, customer: MappedCustomer, run: RunState, now: Date): Promise<void> {
  for (const person of customer.contacts) {
    const existing = await tx.contact.findFirst({ where: { organizationId, email: { equals: person.email, mode: "insensitive" } } });
    if (existing) {
      const patch: { salutation?: "MR" | "MS"; firstName?: string | null; lastName?: string; phone?: string | null } = {};
      if (person.salutation && person.salutation !== existing.salutation) patch.salutation = person.salutation;
      if (person.nameFromLexware) {
        if (person.firstName !== existing.firstName) patch.firstName = person.firstName;
        if (person.lastName !== existing.lastName) patch.lastName = person.lastName;
      }
      if (person.phone && person.phone !== existing.phone) patch.phone = person.phone;
      if (Object.keys(patch).length === 0) continue;
      await tx.contact.update({ where: { id: existing.id }, data: { ...patch, lexwareSyncedAt: now } });
      await audit(tx, ctx, { action: "contact.update", entityType: "contact", entityId: existing.id, organizationId, changes: diffFields(existing, patch, CONTACT_FIELDS), metadata: { source: "lexware" } });
      run.counts.contactsUpdated++;
      continue;
    }
    // Dieselbe Adresse bei einem anderen Kunden: E-Mails dieses Absenders ließen sich sonst nicht mehr eindeutig zuordnen.
    const foreign = await tx.contact.findFirst({ where: { organizationId: { not: organizationId }, email: { equals: person.email, mode: "insensitive" } }, select: { organization: { select: { name: true } } } });
    if (foreign) {
      run.counts.contactsSkipped++;
      run.counts.conflicts++;
      run.issue(customer.lexwareId, customer.name, `Ansprechpartner ${person.email} ist bereits beim Kunden „${foreign.organization.name}“ hinterlegt – nicht übernommen.`);
      continue;
    }
    const hasPrimary = person.primary ? Boolean(await tx.contact.findFirst({ where: { organizationId, isPrimary: true }, select: { id: true } })) : true;
    const created = await tx.contact.create({
      data: { organizationId, salutation: person.salutation, firstName: person.firstName, lastName: person.lastName, email: person.email, phone: person.phone, isPrimary: person.primary && !hasPrimary, lexwareSyncedAt: now },
    });
    await audit(tx, ctx, { action: "contact.create", entityType: "contact", entityId: created.id, organizationId, metadata: { name: [created.firstName, created.lastName].filter(Boolean).join(" "), source: "lexware" } });
    run.counts.contactsCreated++;
  }
}

async function createFromLexware(tx: Prisma.TransactionClient, ctx: Ctx, customer: MappedCustomer, run: RunState, now: Date): Promise<void> {
  const customerNumber = customer.customerNumber ? await freeCustomerNumber(tx, customer.customerNumber, null, customer, run) : null;
  const domains = await addableDomains(tx, customer, [], null, run);
  const org = await tx.organization.create({
    data: {
      name: customer.name,
      customerNumber,
      address: customer.address,
      phone: customer.phone,
      domains,
      lexwareId: customer.lexwareId,
      lexwareCustomerNumber: customer.customerNumber,
      lexwareVersion: customer.version,
      lexwareSyncedAt: now,
      ...logoFieldsOnDomainChange(null, domains, now),
    },
  });
  await audit(tx, ctx, { action: "organization.create", entityType: "organization", entityId: org.id, organizationId: org.id, metadata: { name: org.name, source: "lexware", lexwareCustomerNumber: customer.customerNumber } });
  run.counts.created++;
  run.counts.domainsAdded += domains.length;
  await syncContacts(tx, ctx, org.id, customer, run, now);
}

async function updateFromLexware(tx: Prisma.TransactionClient, ctx: Ctx, org: OrgRow, customer: MappedCustomer, run: RunState, now: Date): Promise<void> {
  const newlyLinked = org.lexwareId === null;
  const patch: { name?: string; customerNumber?: string | null; domains?: string[]; phone?: string | null; address?: string | null; isActive?: boolean } = {};
  if (customer.name !== org.name) patch.name = customer.name;
  if (customer.address && customer.address !== org.address) patch.address = customer.address;
  if (customer.phone && customer.phone !== org.phone) patch.phone = customer.phone;
  // Die Kundennummer wird nur gesetzt, wenn sie leer ist oder bisher aus Lexware stammte – eine eigene Nummer
  // (z. B. der CardCode aus SAP Business One) bleibt unangetastet.
  const numberFromLexware = org.customerNumber === null || (org.lexwareCustomerNumber !== null && org.customerNumber === org.lexwareCustomerNumber);
  if (customer.customerNumber && numberFromLexware && customer.customerNumber !== org.customerNumber) {
    const number = await freeCustomerNumber(tx, customer.customerNumber, org.id, customer, run);
    if (number) patch.customerNumber = number;
  }

  let archivedNow = false;
  if (customer.archived && !org.lexwareArchived) {
    if (org.isActive) {
      patch.isActive = false;
      archivedNow = true;
    }
  } else if (!customer.archived && org.lexwareArchived && !org.isActive) {
    // Nur reaktivieren, was der Abgleich selbst wegen der Archivierung deaktiviert hatte.
    patch.isActive = true;
  }
  let domainsAdded = 0;
  if (!customer.archived) {
    const domains = await addableDomains(tx, customer, org.domains, org.id, run);
    if (domains.length !== org.domains.length) {
      patch.domains = domains;
      domainsAdded = domains.length - org.domains.length;
    }
  }

  const visible = Object.keys(patch).length > 0 || newlyLinked;
  const lexwareFields = {
    lexwareId: customer.lexwareId,
    lexwareCustomerNumber: customer.customerNumber,
    lexwareVersion: customer.version,
    lexwareArchived: customer.archived ? org.lexwareArchived || archivedNow : false,
  };
  const technicalChange =
    org.lexwareCustomerNumber !== lexwareFields.lexwareCustomerNumber || org.lexwareVersion !== lexwareFields.lexwareVersion || org.lexwareArchived !== lexwareFields.lexwareArchived;
  if (visible || technicalChange) {
    await tx.organization.update({ where: { id: org.id }, data: { ...patch, ...lexwareFields, ...(visible ? { lexwareSyncedAt: now } : {}), ...logoFieldsOnDomainChange(org, patch.domains, now) } });
  }
  if (visible) {
    await audit(tx, ctx, {
      action: "organization.update",
      entityType: "organization",
      entityId: org.id,
      organizationId: org.id,
      changes: diffFields(org, patch, ORG_FIELDS),
      metadata: { source: "lexware", ...(newlyLinked ? { linked: true, lexwareCustomerNumber: customer.customerNumber } : {}), ...(archivedNow ? { archived: true } : {}) },
    });
    run.counts.updated++;
  } else {
    run.counts.unchanged++;
  }
  if (archivedNow) run.counts.archived++;
  run.counts.domainsAdded += domainsAdded;
  // Archivierte Kunden erhalten keine neuen Ansprechpartner mehr.
  if (!customer.archived) await syncContacts(tx, ctx, org.id, customer, run, now);
}

async function processEntry(ctx: Ctx, raw: unknown, run: RunState, now: Date): Promise<void> {
  const mapped = mapLexwareContact(raw);
  const seenId = mapped.kind === "customer" ? mapped.customer.lexwareId : mapped.lexwareId;
  if (seenId) run.seen.add(seenId);
  if (mapped.kind === "invalid") {
    run.counts.errors++;
    run.issue(mapped.lexwareId, null, mapped.reason);
    return;
  }
  if (mapped.kind === "skip") {
    run.counts.skipped++;
    // Privatpersonen sind der Normalfall und erscheinen nicht einzeln in den Hinweisen.
    if (!mapped.reason.startsWith("Privatperson")) run.issue(mapped.lexwareId, mapped.name, mapped.reason);
    return;
  }
  const customer = mapped.customer;
  try {
    await inTransaction(prisma, async (tx) => {
      const linked = await tx.organization.findUnique({ where: { lexwareId: customer.lexwareId }, select: orgSelect });
      if (linked) return updateFromLexware(tx, ctx, linked, customer, run, now);
      if (customer.archived) {
        run.counts.skipped++;
        return;
      }
      const match = await findMatch(tx, customer, run);
      if (match) return updateFromLexware(tx, ctx, match, customer, run, now);
      return createFromLexware(tx, ctx, customer, run, now);
    });
  } catch (err) {
    run.counts.errors++;
    const code = (err as { code?: string } | null)?.code;
    const message = code === "P2002" ? "Konflikt mit einem gleichzeitig geänderten Eintrag – wird beim nächsten Abgleich erneut versucht." : "Der Kunde konnte nicht übernommen werden (Einzelheiten im Protokoll des Servers).";
    run.issue(customer.lexwareId, customer.name, message);
    logger.error({ err, lexwareId: customer.lexwareId }, "Lexware-Kontakt konnte nicht übernommen werden");
  }
}

/** Ein vollständiger Lauf mit dem angegebenen Schlüssel – ohne Sperre und ohne Statusspeicherung (siehe `runLexwareSync`). */
export async function syncCustomers(ctx: Ctx, apiKey: string, trigger: LexwareSyncTrigger, now = new Date()): Promise<LexwareRunResult> {
  const run = new RunState();
  const client = new LexwareClient(apiKey, env().LEXWARE_API_BASE_URL);
  let pages = 0;
  let error: string | null = null;
  try {
    ({ pages } = await client.forEachCustomerPage(async (page) => {
      pages++;
      for (const raw of page.content) {
        run.counts.fetched++;
        await processEntry(ctx, raw, run, now);
      }
    }));
  } catch (err) {
    error = describeLexwareError(err);
  }
  // Nur nach einem vollständigen, fehlerfreien Lauf: Wer in Lexware fehlt, ist dort gelöscht.
  if (error === null && pages > 0 && run.counts.errors === 0) await removeMissing(ctx, run, now);
  return { ok: error === null, trigger, counts: run.counts, issues: run.issues, moreIssues: run.moreIssues, pages, error };
}

/** Hat der Lauf etwas verändert oder ist etwas schiefgegangen? (Nur dann protokolliert der stündliche Lauf.) */
function noteworthy(result: LexwareRunResult): boolean {
  const c = result.counts;
  return !result.ok || c.created + c.updated + c.archived + c.errors + c.contactsCreated + c.contactsUpdated + (c.deleted ?? 0) + (c.removedDeactivated ?? 0) > 0;
}

/**
 * Abgleich mit Sperre, Zustand in `LexwareSettings` und Audit-Eintrag. Ausgeschaltet oder ohne Schlüssel: keine
 * Wirkung (`disabled`). Läuft bereits ein Abgleich: `busy`.
 */
export async function runLexwareSync(ctx: Ctx, trigger: LexwareSyncTrigger): Promise<LexwareSyncOutcome> {
  const locked = await withAdvisoryLock("lexware.sync", async (): Promise<LexwareSyncOutcome> => {
    const settings = await prisma.lexwareSettings.findUnique({ where: { id: LEXWARE_SETTINGS_ID } });
    if (!settings?.apiKeyEncrypted) return { state: "disabled", reason: "Es ist kein API-Schlüssel für Lexware Office hinterlegt." };
    if (!settings.enabled) return { state: "disabled", reason: "Der Abgleich mit Lexware Office ist ausgeschaltet." };
    const startedAt = new Date();
    await prisma.lexwareSettings.update({ where: { id: LEXWARE_SETTINGS_ID }, data: { lastRunStartedAt: startedAt, lastRunTrigger: trigger } });

    let result: LexwareRunResult;
    try {
      const apiKey = decryptSecret(settings.apiKeyEncrypted, LEXWARE_KEY_PURPOSE, "Der gespeicherte API-Schlüssel");
      result = await syncCustomers(ctx, apiKey, trigger, startedAt);
    } catch (err) {
      result = { ok: false, trigger, counts: emptyCounts(), issues: [], moreIssues: 0, pages: 0, error: describeLexwareError(err) };
    }
    const finishedAt = new Date();
    await prisma.lexwareSettings.update({
      where: { id: LEXWARE_SETTINGS_ID },
      data: {
        lastRunFinishedAt: finishedAt,
        lastRunResult: { counts: result.counts, issues: result.issues, moreIssues: result.moreIssues, pages: result.pages } as Prisma.InputJsonValue,
        lastRunError: result.error,
        ...(result.ok ? { lastSuccessAt: finishedAt } : {}),
      },
    });
    if (trigger === "manual" || noteworthy(result)) {
      await audit(prisma, ctx, {
        action: "lexware.sync",
        entityType: "lexware",
        entityId: LEXWARE_SETTINGS_ID,
        metadata: { trigger, ok: result.ok, ...result.counts, error: result.error },
      });
    }
    if (!result.ok) logger.warn({ error: result.error, trigger }, "Abgleich mit Lexware Office fehlgeschlagen");
    return { state: result.ok ? "ok" : "failed", result };
  });
  return locked.acquired ? locked.result : { state: "busy" };
}

/** Höchstens so viele Kunden werden je Lauf als „in Lexware gelöscht“ behandelt – mehr deutet auf einen Fehler hin. */
const MAX_REMOVED_ABSOLUTE = 10;
const MAX_REMOVED_SHARE = 0.1;

/**
 * Verknüpfte Kunden, die in Lexware nicht mehr vorkommen (dort gelöscht): ohne Tickets, Zeitbuchungen und Verträge
 * werden sie samt Ansprechpartnern gelöscht; mit Verlauf nur deaktiviert, damit Tickets und Abrechnungsdaten erhalten
 * bleiben. Taucht ein deaktivierter Kunde wieder auf, aktiviert ihn der Abgleich wie nach einer Archivierung.
 * Schutz: Fehlen auffällig viele Kunden auf einmal (mehr als 10 bzw. 10 %), geschieht nichts – nur ein Hinweis.
 */
async function removeMissing(ctx: Ctx, run: RunState, now: Date): Promise<void> {
  const linked = await prisma.organization.findMany({ where: { lexwareId: { not: null } }, select: { id: true, name: true, lexwareId: true, isActive: true, lexwareArchived: true, logoStorageKey: true } });
  const missing = linked.filter((o) => !run.seen.has(o.lexwareId!) && !(o.lexwareArchived && !o.isActive));
  if (missing.length === 0) return;
  if (missing.length > Math.max(MAX_REMOVED_ABSOLUTE, Math.floor(linked.length * MAX_REMOVED_SHARE))) {
    run.issue(null, null, `${missing.length} verknüpfte Kunden fehlen in Lexware. Zur Sicherheit wurde nichts gelöscht oder deaktiviert – bitte in Lexware prüfen.`);
    return;
  }
  for (const org of missing) {
    try {
      const outcome = await inTransaction(prisma, async (tx) => {
        const [tickets, timeEntries, contracts] = await Promise.all([
          tx.ticket.count({ where: { organizationId: org.id } }),
          tx.timeEntry.count({ where: { organizationId: org.id } }),
          tx.supportContract.count({ where: { organizationId: org.id } }),
        ]);
        const meta = { source: "lexware", reason: "in Lexware gelöscht", lexwareId: org.lexwareId, name: org.name };
        if (tickets + timeEntries + contracts === 0) {
          await audit(tx, ctx, { action: "organization.delete", entityType: "organization", entityId: org.id, metadata: meta });
          await tx.contact.deleteMany({ where: { organizationId: org.id } });
          await tx.organization.delete({ where: { id: org.id } });
          return "deleted" as const;
        }
        await tx.organization.update({ where: { id: org.id }, data: { isActive: false, lexwareArchived: true, lexwareSyncedAt: now } });
        await audit(tx, ctx, { action: "organization.update", entityType: "organization", entityId: org.id, organizationId: org.id, changes: { isActive: { from: org.isActive, to: false } }, metadata: { ...meta, tickets, timeEntries, contracts } });
        return "deactivated" as const;
      });
      if (outcome === "deleted") {
        run.counts.deleted = (run.counts.deleted ?? 0) + 1;
        if (org.logoStorageKey) await storage().delete(org.logoStorageKey).catch(() => undefined);
      } else {
        run.counts.removedDeactivated = (run.counts.removedDeactivated ?? 0) + 1;
        run.issue(org.lexwareId, org.name, "In Lexware gelöscht – deaktiviert, weil Tickets, Zeiten oder Verträge vorhanden sind.");
      }
    } catch (err) {
      // Z. B. weitere Verweise (Kommentare von Ansprechpartnern): dann nur deaktivieren.
      logger.warn({ err, organizationId: org.id }, "In Lexware gelöschter Kunde konnte nicht gelöscht werden – wird deaktiviert");
      await prisma.organization.update({ where: { id: org.id }, data: { isActive: false, lexwareArchived: true } }).catch(() => undefined);
      run.counts.removedDeactivated = (run.counts.removedDeactivated ?? 0) + 1;
      run.issue(org.lexwareId, org.name, "In Lexware gelöscht – deaktiviert (konnte wegen weiterer Verweise nicht gelöscht werden).");
    }
  }
}
