import type { z } from "zod";
import type { Ctx } from "@/lib/context";
import { inTransaction, prisma, type Db } from "@/lib/db";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { ACTIVE_STATUSES } from "@/lib/labels";
import { audit, diffFields } from "@/modules/audit/audit";
import { assertCan, assertOrgAccess, can, orgIdWhere } from "@/modules/auth/permissions";
import { currentContractWhere, isContractCurrent } from "@/modules/contracts/validity";
import { logoFieldsOnDomainChange, logoUrlSelect, organizationLogoInfo, organizationLogoUrl } from "@/modules/logos/service";
import { revokePortalSessions } from "@/modules/portal/session";
import { contractUsage } from "@/modules/time/quota";
import type { contactSchema, organizationSchema, updateContactSchema, updateOrganizationSchema } from "./schemas";

type OrgData = z.output<typeof organizationSchema>;
type OrgPatch = z.output<typeof updateOrganizationSchema>;
type ContactData = z.output<typeof contactSchema>;
type ContactPatch = z.output<typeof updateContactSchema>;

const ORG_FIELDS = ["name", "customerNumber", "domains", "website", "phone", "address", "notes", "technicalNotes", "defaultHourlyRateCents", "isActive", "isVip", "surveyOptOut", "defaultLanguage"] as const;
const CONTACT_FIELDS = ["salutation", "firstName", "lastName", "email", "phone", "mobile", "position", "notes", "isPrimary", "isActive", "portalAccess", "portalSeesAllCompanyTickets", "language"] as const;

export async function listOrganizations(ctx: Ctx, query: { q?: string; includeInactive?: boolean } = {}) {
  assertCan(ctx, "customer.read");
  const q = query.q?.trim();
  const orgs = await prisma.organization.findMany({
    where: {
      ...orgIdWhere(ctx),
      ...(query.includeInactive ? {} : { isActive: true }),
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: "insensitive" } },
              { customerNumber: { contains: q, mode: "insensitive" } },
              { contacts: { some: { OR: [{ lastName: { contains: q, mode: "insensitive" } }, { firstName: { contains: q, mode: "insensitive" } }, { email: { contains: q, mode: "insensitive" } }] } } },
            ],
          }
        : {}),
    },
    orderBy: { name: "asc" },
    take: 500,
    select: { id: true, name: true, customerNumber: true, phone: true, isActive: true, ...logoUrlSelect, _count: { select: { contacts: true } } },
  });
  const open = await prisma.ticket.groupBy({
    by: ["organizationId"],
    where: { organizationId: { in: orgs.map((o) => o.id) }, status: { in: ACTIVE_STATUSES }, mergedIntoId: null, deletedAt: null },
    _count: { _all: true },
  });
  const openById = new Map(open.map((o) => [o.organizationId, o._count._all]));
  return orgs.map((o) => ({ id: o.id, name: o.name, customerNumber: o.customerNumber, phone: o.phone, isActive: o.isActive, logoUrl: organizationLogoUrl(o), contactCount: o._count.contacts, openTicketCount: openById.get(o.id) ?? 0 }));
}
export type OrganizationListItem = Awaited<ReturnType<typeof listOrganizations>>[number];

export async function getOrganization(ctx: Ctx, id: string) {
  assertCan(ctx, "customer.read");
  assertOrgAccess(ctx, id, "Kunde");
  const org = await prisma.organization.findUnique({
    where: { id },
    include: {
      contacts: { orderBy: [{ isActive: "desc" }, { isPrimary: "desc" }, { lastName: "asc" }] },
      contracts: {
        orderBy: [{ status: "asc" }, { validFrom: "desc" }],
        include: { slaPolicy: { select: { id: true, name: true } }, rates: { include: { serviceType: { select: { name: true } } } } },
      },
    },
  });
  if (!org) throw new NotFoundError("Kunde");
  const [ticketCounts, usage] = await Promise.all([
    prisma.ticket.groupBy({ by: ["status"], where: { organizationId: id, mergedIntoId: null, deletedAt: null }, _count: { _all: true } }),
    Promise.all(org.contracts.map((c) => contractUsage(prisma, c))),
  ]);
  return {
    id: org.id,
    name: org.name,
    customerNumber: org.customerNumber,
    domains: org.domains,
    website: org.website,
    phone: org.phone,
    address: org.address,
    notes: org.notes,
    technicalNotes: org.technicalNotes,
    defaultHourlyRateCents: org.defaultHourlyRateCents,
    isActive: org.isActive,
    /** VIP-Kunde (Bedingung in Regeln, Kennzeichen in der Oberfläche). */
    isVip: org.isVip,
    /** Keine Zufriedenheitsumfragen an Ansprechpartner dieses Kunden. */
    surveyOptOut: org.surveyOptOut,
    /** Standardsprache der Kundenkommunikation (DE, EN). */
    defaultLanguage: org.defaultLanguage,
    createdAt: org.createdAt,
    logo: organizationLogoInfo(org),
    /** Verknüpfung mit Lexware Office: Name, Anschrift und Telefon werden dort gepflegt (docs/LEXWARE.md). */
    lexware: org.lexwareId ? { customerNumber: org.lexwareCustomerNumber, syncedAt: org.lexwareSyncedAt, archived: org.lexwareArchived } : null,
    /** Datenschutz: Dürfen Inhalte dieses Kunden an KI-Anbieter gehen (docs/AI.md)? Ändern dürfen nur Administratoren. */
    aiProcessing: org.aiProcessing,
    aiProcessingChangedAt: org.aiProcessingChangedAt,
    signatureMarker: org.signatureMarker,
    signatureMarkerAt: org.signatureMarkerAt,
    signatureAnchor: org.signatureAnchor,
    canManageAi: can(ctx, "ai.manage"),
    contacts: org.contacts.map((c) => ({
      id: c.id,
      salutation: c.salutation,
      firstName: c.firstName,
      lastName: c.lastName,
      name: [c.firstName, c.lastName].filter(Boolean).join(" "),
      email: c.email,
      phone: c.phone,
      mobile: c.mobile,
      position: c.position,
      notes: c.notes,
      isPrimary: c.isPrimary,
      isActive: c.isActive,
      portalAccess: c.portalAccess,
      portalSeesAllCompanyTickets: c.portalSeesAllCompanyTickets,
      /** Eigene Sprache (null = Standardsprache des Kunden). */
      language: c.language,
      /** Mit einem Microsoft-Konto verknüpft (erste Anmeldung im Portal) und zuletzt angemeldet. */
      portalLinked: c.portalEntraObjectId !== null,
      portalLastLoginAt: c.portalLastLoginAt,
      portalInvitedAt: c.portalInvitedAt,
    })),
    contracts: org.contracts.map((c, i) => ({
      id: c.id,
      name: c.name,
      contractNumber: c.contractNumber,
      status: c.status,
      validFrom: c.validFrom.toISOString().slice(0, 10),
      validTo: c.validTo?.toISOString().slice(0, 10) ?? null,
      slaPolicy: c.slaPolicy,
      hourlyRateCents: c.hourlyRateCents,
      includedMinutes: c.includedMinutes,
      quotaPeriod: c.quotaPeriod,
      roundingMode: c.roundingMode,
      roundingIncrementMinutes: c.roundingIncrementMinutes,
      minimumMinutes: c.minimumMinutes,
      isDefault: c.isDefault,
      /** Aktiv und heute innerhalb der Laufzeit – nur solche Verträge lassen sich Tickets zuordnen. */
      isCurrent: isContractCurrent(c),
      notes: c.notes,
      rates: c.rates.map((r) => ({ serviceTypeId: r.serviceTypeId, serviceTypeName: r.serviceType.name, hourlyRateCents: r.hourlyRateCents })),
      usage: usage[i]!,
    })),
    ticketCounts: Object.fromEntries(ticketCounts.map((t) => [t.status, t._count._all])) as Partial<Record<string, number>>,
    canEditContracts: can(ctx, "contract.write"),
    /** Kundennummer und E-Mail-Domains wirken kundenübergreifend (Eindeutigkeit, spätere E-Mail-Zuordnung). */
    canEditIdentity: ctx.scope.kind === "all",
  };
}
export type OrganizationDetail = Awaited<ReturnType<typeof getOrganization>>;

/**
 * Felder mit Wirkung über den einzelnen Kunden hinaus sind zusätzlich geschützt:
 *  - Stundensatz: bestimmt die Abrechnung → wie Verträge nur mit `contract.write`
 *  - Kundennummer, E-Mail-Domains: global eindeutig bzw. maßgeblich für die spätere E-Mail-Zuordnung
 *    → nicht für Benutzer mit eingeschränktem Kundenumfang
 */
function assertOrganizationFieldRights(ctx: Ctx, input: OrgPatch, before?: { defaultHourlyRateCents: number | null; customerNumber: string | null; domains: string[] }) {
  const rateChanged = input.defaultHourlyRateCents !== undefined && input.defaultHourlyRateCents !== (before?.defaultHourlyRateCents ?? null);
  if (rateChanged && !can(ctx, "contract.write")) throw new ForbiddenError("Den Standard-Stundensatz dürfen nur Administratoren ändern.");
  const identityChanged =
    (input.customerNumber !== undefined && input.customerNumber !== (before?.customerNumber ?? null)) ||
    (input.domains !== undefined && JSON.stringify([...input.domains].sort()) !== JSON.stringify([...(before?.domains ?? [])].sort()));
  if (identityChanged && ctx.scope.kind !== "all") throw new ForbiddenError("Kundennummer und E-Mail-Domains können Sie mit eingeschränktem Kundenzugriff nicht ändern.");
}

export async function createOrganization(ctx: Ctx, input: OrgData) {
  assertCan(ctx, "customer.write");
  // Neue Kunden legen nur Benutzer mit vollem Kundenumfang an.
  if (ctx.scope.kind !== "all") throw new ForbiddenError("Mit eingeschränktem Kundenzugriff können Sie keine Kunden anlegen.");
  assertOrganizationFieldRights(ctx, input);
  return inTransaction(prisma, async (tx) => {
    const org = await tx.organization.create({ data: { ...input, ...logoFieldsOnDomainChange(null, input.domains) } });
    await audit(tx, ctx, { action: "organization.create", entityType: "organization", entityId: org.id, organizationId: org.id, metadata: { name: org.name } });
    return { id: org.id };
  });
}

export async function updateOrganization(ctx: Ctx, id: string, patch: OrgPatch) {
  assertCan(ctx, "customer.write");
  assertOrgAccess(ctx, id, "Kunde");
  return inTransaction(prisma, async (tx) => {
    const before = await tx.organization.findUnique({ where: { id } });
    if (!before) throw new NotFoundError("Kunde");
    assertOrganizationFieldRights(ctx, patch, before);
    // Neue Kundendomain: Logosuche anfordern (der Worker erledigt sie; hier wird nichts abgerufen).
    await tx.organization.update({ where: { id }, data: { ...patch, ...logoFieldsOnDomainChange(before, patch.domains) } });
    await audit(tx, ctx, { action: "organization.update", entityType: "organization", entityId: id, organizationId: id, changes: diffFields(before, patch, ORG_FIELDS) });
    return { id };
  });
}

/**
 * Die E-Mail-Adresse eines Ansprechpartners bestimmt, welchem Kunden eingehende E-Mails dieses Absenders zugeordnet
 * werden (Phase 2) – sie wirkt also über den einzelnen Kunden hinaus. Benutzer mit eingeschränktem Kundenumfang
 * dürfen deshalb keine Adresse hinterlegen, die bereits zu einem anderen Kunden gehört (als dessen Ansprechpartner
 * oder über dessen E-Mail-Domain): Sie könnten sonst künftige E-Mails dieses Absenders in den eigenen Kunden
 * umlenken und dort lesen. Die Meldung nennt den anderen Kunden bewusst nicht.
 */
async function assertContactEmailRights(db: Db, ctx: Ctx, organizationId: string, email: string | null | undefined): Promise<void> {
  if (!email || ctx.scope.kind === "all") return;
  const domain = email.slice(email.lastIndexOf("@") + 1).toLowerCase();
  // Nacheinander: `db` kann eine Transaktion sein, und eine Transaktion führt immer nur eine Abfrage zugleich aus.
  const foreignContact = await db.contact.findFirst({ where: { organizationId: { not: organizationId }, email: { equals: email, mode: "insensitive" } }, select: { id: true } });
  const foreignDomain = foreignContact ? null : await db.organization.findFirst({ where: { id: { not: organizationId }, domains: { has: domain } }, select: { id: true } });
  if (foreignContact || foreignDomain) {
    throw new ForbiddenError("Diese E-Mail-Adresse ist bereits einem anderen Kunden zugeordnet und kann mit eingeschränktem Kundenzugriff nicht hinterlegt werden. Bitte wenden Sie sich an einen Administrator.");
  }
}

export async function createContact(ctx: Ctx, organizationId: string, input: ContactData) {
  assertCan(ctx, "customer.write");
  assertOrgAccess(ctx, organizationId, "Kunde");
  return inTransaction(prisma, async (tx) => {
    if (!(await tx.organization.findUnique({ where: { id: organizationId }, select: { id: true } }))) throw new NotFoundError("Kunde");
    await assertContactEmailRights(tx, ctx, organizationId, input.email);
    if (input.isPrimary) await tx.contact.updateMany({ where: { organizationId, isPrimary: true }, data: { isPrimary: false } });
    assertPortalAccessPossible(input);
    const contact = await tx.contact.create({ data: { ...input, organizationId } });
    await audit(tx, ctx, { action: "contact.create", entityType: "contact", entityId: contact.id, organizationId, metadata: { name: [contact.firstName, contact.lastName].filter(Boolean).join(" ") } });
    return { id: contact.id };
  });
}

export async function updateContact(ctx: Ctx, contactId: string, patch: ContactPatch) {
  assertCan(ctx, "customer.write");
  return inTransaction(prisma, async (tx) => {
    const before = await tx.contact.findUnique({ where: { id: contactId } });
    if (!before) throw new NotFoundError("Ansprechpartner");
    assertOrgAccess(ctx, before.organizationId, "Ansprechpartner");
    if (patch.email !== undefined && patch.email?.toLowerCase() !== before.email?.toLowerCase()) await assertContactEmailRights(tx, ctx, before.organizationId, patch.email);
    if (patch.isPrimary) await tx.contact.updateMany({ where: { organizationId: before.organizationId, isPrimary: true, id: { not: contactId } }, data: { isPrimary: false } });
    assertPortalAccessPossible({ ...before, ...patch });
    // Kundenportal: Eine neue E-Mail-Adresse gehört womöglich zu einem anderen Microsoft-Konto – die Bindung an das
    // bisherige Konto wird aufgehoben, die nächste Anmeldung bindet neu. Entzogener Zugang oder Deaktivierung beenden
    // laufende Portal-Sitzungen sofort (zusätzlich zur Prüfung bei jedem Aufruf).
    const emailChanged = patch.email !== undefined && (patch.email?.toLowerCase() ?? null) !== (before.email?.toLowerCase() ?? null);
    const unlink = emailChanged && before.portalEntraObjectId !== null;
    await tx.contact.update({ where: { id: contactId }, data: { ...patch, ...(unlink ? { portalEntraTenantId: null, portalEntraObjectId: null, portalLinkedAt: null } : {}) } });
    const after = { ...before, ...patch };
    if (emailChanged || !after.portalAccess || !after.isActive) await revokePortalSessions(tx, contactId);
    await audit(tx, ctx, {
      action: "contact.update",
      entityType: "contact",
      entityId: contactId,
      organizationId: before.organizationId,
      changes: diffFields(before, patch, CONTACT_FIELDS),
      metadata: unlink ? { portalUnlinked: true } : null,
    });
    return { id: contactId };
  });
}

/** Zugang zum Kundenportal setzt eine E-Mail-Adresse voraus – sie ist das, woran die Anmeldung den Ansprechpartner erkennt. */
function assertPortalAccessPossible(c: { portalAccess?: boolean; email?: string | null }): void {
  if (c.portalAccess && !c.email) throw new ValidationError("Für den Zugang zum Kundenportal braucht der Ansprechpartner eine E-Mail-Adresse.");
}

/** Kompakte Listen für Auswahlfelder (Ticketformular). */
export async function listContactsForOrganization(ctx: Ctx, organizationId: string) {
  assertCan(ctx, "customer.read");
  assertOrgAccess(ctx, organizationId, "Kunde");
  const [contacts, contracts] = await Promise.all([
    prisma.contact.findMany({ where: { organizationId, isActive: true }, orderBy: [{ isPrimary: "desc" }, { lastName: "asc" }], select: { id: true, firstName: true, lastName: true, email: true, isPrimary: true } }),
    // Nur Verträge, die aktiv sind und heute innerhalb ihrer Laufzeit liegen.
    prisma.supportContract.findMany({ where: { organizationId, ...currentContractWhere() }, orderBy: [{ isDefault: "desc" }, { name: "asc" }], select: { id: true, name: true, isDefault: true } }),
  ]);
  return {
    contacts: contacts.map((c) => ({ id: c.id, name: [c.firstName, c.lastName].filter(Boolean).join(" "), email: c.email, isPrimary: c.isPrimary })),
    contracts,
  };
}
export type OrganizationOptions = Awaited<ReturnType<typeof listContactsForOrganization>>;
