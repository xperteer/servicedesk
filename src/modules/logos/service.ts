import { createHash, randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { workerCtx, type Ctx } from "@/lib/context";
import { prisma, withAdvisoryLock } from "@/lib/db";
import { env } from "@/lib/env";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { storage } from "@/modules/attachments/storage";
import { audit } from "@/modules/audit/audit";
import { assertCan, assertOrgAccess } from "@/modules/auth/permissions";
import { findLogo, logoDomains, type LogoSearchOptions } from "./fetch";
import { acceptableLogo, LOGO_MIME_LABEL, MAX_LOGO_BYTES, sniffImage, type SniffedImage } from "./image";
import { LogoFetchError } from "./net";

/**
 * Kundenlogos: Anzeige, automatische Suche auf der Website der Kundendomain, Hochladen und Entfernen.
 *
 * Ablauf der automatischen Suche (Worker-Job `logos.fetch`):
 *  - angefordert, wenn eine Domain hinzukommt oder sich ändert (`logoFetchRequestedAt`, in derselben Transaktion
 *    wie die Änderung – auch bei der Zuordnung einer E-Mail; der Eingang selbst ruft nie eine Website ab);
 *  - nachgeholt für Kunden ohne Logo, deren letzter Versuch länger als `LOGO_RETRY_DAYS` zurückliegt;
 *  - nie für hochgeladene Logos und nie nach „Logo entfernen“ (`logoAutoFetch = false`), bis jemand „Logo neu
 *    suchen“ wählt. Ein Seitenaufruf löst nie eine Suche aus.
 */

/** Frühestens nach so vielen Tagen wird für einen Kunden ohne Logo erneut gesucht. */
export const LOGO_RETRY_DAYS = 7;
/** Je Lauf des Jobs höchstens so viele Kunden und so viel Zeit – der Worker arbeitet Jobs nacheinander ab. */
const JOB_BATCH = 5;
const JOB_BUDGET_MS = 20_000;

const LOGO_KEY_PREFIX = "logos";

export function logoSearchEnabled(): boolean {
  return env().LOGO_FETCH_ENABLED;
}

type LogoColumns = {
  id: string;
  logoStorageKey: string | null;
  logoSha256: string | null;
};

/** Adresse des Logos für die Oberfläche; die Prüfsumme im Parameter macht jede neue Datei zu einer neuen Adresse. */
export function organizationLogoUrl(org: LogoColumns): string | null {
  return org.logoStorageKey && org.logoSha256 ? `/api/v1/organizations/${org.id}/logo?v=${org.logoSha256.slice(0, 16)}` : null;
}

/** Auswahl für Lesemodelle, die nur die Logo-Adresse brauchen (Ticketliste, Ticketansicht). */
export const logoUrlSelect = { logoStorageKey: true, logoSha256: true } satisfies Prisma.OrganizationSelect;

/** Angaben zum Logo für die Kundenseite. */
export function organizationLogoInfo(org: LogoColumns & {
  logoMimeType: string | null;
  logoSizeBytes: number | null;
  logoSource: "FETCHED" | "UPLOADED" | null;
  logoSourceUrl: string | null;
  logoDomain: string | null;
  logoUpdatedAt: Date | null;
  logoAutoFetch: boolean;
  logoFetchRequestedAt: Date | null;
  logoCheckedAt: Date | null;
  logoError: string | null;
  domains: string[];
}) {
  const url = organizationLogoUrl(org);
  return {
    url,
    source: url ? org.logoSource : null,
    sourceUrl: url ? org.logoSourceUrl : null,
    domain: url ? org.logoDomain : null,
    format: url && org.logoMimeType ? (LOGO_MIME_LABEL[org.logoMimeType as keyof typeof LOGO_MIME_LABEL] ?? org.logoMimeType) : null,
    sizeBytes: url ? org.logoSizeBytes : null,
    updatedAt: url ? org.logoUpdatedAt : null,
    /** false nach „Logo entfernen“: keine automatische Suche, bis jemand „Logo neu suchen“ wählt. */
    autoFetch: org.logoAutoFetch,
    /** Eine Suche ist angefordert und folgt mit dem nächsten Lauf des Workers. */
    pending: org.logoAutoFetch && org.logoFetchRequestedAt !== null && org.logoSource !== "UPLOADED",
    checkedAt: org.logoCheckedAt,
    /** Grund des letzten erfolglosen Versuchs (null nach Erfolg). */
    error: org.logoError,
    /** Domains, auf denen gesucht würde (ohne Freemail-Anbieter). */
    searchDomains: logoDomains(org.domains),
    /** false, wenn die Suche im Internet für diese Installation ausgeschaltet ist (LOGO_FETCH_ENABLED=false). */
    searchEnabled: logoSearchEnabled(),
  };
}

/**
 * Datenbankänderung, wenn sich die Domains eines Kunden ändern: Kommt eine neue für die Suche geeignete Domain hinzu,
 * wird die Suche angefordert – außer bei hochgeladenem Logo oder nach „Logo entfernen“.
 */
export function logoFieldsOnDomainChange(
  before: { domains: string[]; logoSource: "FETCHED" | "UPLOADED" | null; logoAutoFetch: boolean } | null,
  nextDomains: readonly string[] | undefined,
  now = new Date(),
): { logoFetchRequestedAt?: Date } {
  if (nextDomains === undefined) return {};
  if (before && (before.logoSource === "UPLOADED" || !before.logoAutoFetch)) return {};
  const previous = new Set(logoDomains(before?.domains ?? []));
  const added = logoDomains(nextDomains).some((d) => !previous.has(d));
  return added ? { logoFetchRequestedAt: now } : {};
}

// ───────────── Auslieferung ─────────────

export async function getOrganizationLogoFile(ctx: Ctx, organizationId: string) {
  assertCan(ctx, "customer.read");
  assertOrgAccess(ctx, organizationId, "Logo");
  const org = await prisma.organization.findUnique({ where: { id: organizationId }, select: { logoStorageKey: true, logoMimeType: true, logoSizeBytes: true, logoSha256: true } });
  if (!org?.logoStorageKey || !org.logoMimeType || !org.logoSha256) throw new NotFoundError("Logo");
  return { mimeType: org.logoMimeType, sizeBytes: org.logoSizeBytes ?? 0, sha256: org.logoSha256, stream: await storage().stream(org.logoStorageKey) };
}

// ───────────── Speichern ─────────────

type StoreInput = { data: Buffer; image: SniffedImage; source: "FETCHED" | "UPLOADED"; sourceUrl: string | null; domain: string | null };

/**
 * Legt die Datei ab und setzt sie als Logo. `onlyIf` macht die Übernahme bedingt (Worker: nur, wenn sich seit dem
 * Lesen nichts geändert hat). Liefert false, wenn die Bedingung nicht (mehr) erfüllt war – die Datei wird dann wieder
 * entfernt. Die vorherige Datei wird erst nach erfolgreichem Umstellen gelöscht.
 */
async function storeLogo(ctx: Ctx, organizationId: string, input: StoreInput, now: Date, onlyIf: Prisma.OrganizationWhereInput = {}): Promise<boolean> {
  const storageKey = `${LOGO_KEY_PREFIX}/${organizationId}/${randomUUID()}`;
  const sha256 = createHash("sha256").update(input.data).digest("hex");
  await storage().put(storageKey, input.data);
  let previousKey: string | null = null;
  let stored = false;
  try {
    stored = await prisma.$transaction(async (tx) => {
      const before = await tx.organization.findFirst({ where: { id: organizationId, ...onlyIf }, select: { logoStorageKey: true } });
      if (!before) return false;
      previousKey = before.logoStorageKey;
      await tx.organization.update({
        where: { id: organizationId },
        data: {
          logoStorageKey: storageKey,
          logoMimeType: input.image.mime,
          logoSizeBytes: input.data.length,
          logoSha256: sha256,
          logoSource: input.source,
          logoSourceUrl: input.sourceUrl,
          logoDomain: input.domain,
          logoUpdatedAt: now,
          logoAutoFetch: true,
          logoFetchRequestedAt: null,
          logoError: null,
          ...(input.source === "FETCHED" ? { logoCheckedAt: now } : {}),
        },
      });
      await audit(tx, ctx, {
        action: input.source === "UPLOADED" ? "organization.logo_upload" : "organization.logo_fetch",
        entityType: "organization",
        entityId: organizationId,
        organizationId,
        metadata:
          input.source === "UPLOADED"
            ? { format: LOGO_MIME_LABEL[input.image.mime], sizeBytes: input.data.length, width: input.image.width, height: input.image.height }
            : { found: true, domain: input.domain, sourceUrl: input.sourceUrl, format: LOGO_MIME_LABEL[input.image.mime], width: input.image.width, height: input.image.height },
      });
      return true;
    });
  } finally {
    const obsolete = stored ? previousKey : storageKey;
    if (obsolete) await storage().delete(obsolete).catch((err) => logger.warn({ err, storageKey: obsolete }, "Logodatei konnte nicht gelöscht werden"));
  }
  return stored;
}

/** „Logo hochladen“: gleiche Prüfung wie bei der Suche – Inhalt statt Dateiname oder Browserangabe. */
export async function uploadOrganizationLogo(ctx: Ctx, organizationId: string, data: Buffer, now = new Date()) {
  assertCan(ctx, "customer.write");
  assertOrgAccess(ctx, organizationId, "Kunde");
  if (!(await prisma.organization.findUnique({ where: { id: organizationId }, select: { id: true } }))) throw new NotFoundError("Kunde");
  if (data.length === 0) throw new ValidationError("Die Datei ist leer.");
  if (data.length > MAX_LOGO_BYTES) throw new ValidationError(`Das Logo darf höchstens ${MAX_LOGO_BYTES / 1024} KB groß sein.`);
  const image = sniffImage(data);
  if (!image) throw new ValidationError("Als Logo eignen sich PNG, JPEG, GIF, WebP oder ICO. SVG und andere Formate werden nicht angenommen.");
  if (!acceptableLogo(image)) throw new ValidationError("Das Bild ist zu klein (mindestens 16 × 16 Pixel).");
  await storeLogo(ctx, organizationId, { data, image, source: "UPLOADED", sourceUrl: null, domain: null }, now);
  return getLogoState(organizationId);
}

/** „Logo entfernen“: löscht die Datei und schaltet die automatische Suche ab, bis jemand „Logo neu suchen“ wählt. */
export async function removeOrganizationLogo(ctx: Ctx, organizationId: string) {
  assertCan(ctx, "customer.write");
  assertOrgAccess(ctx, organizationId, "Kunde");
  const previous = await prisma.$transaction(async (tx) => {
    const org = await tx.organization.findUnique({ where: { id: organizationId }, select: { logoStorageKey: true, logoSource: true } });
    if (!org) throw new NotFoundError("Kunde");
    await tx.organization.update({ where: { id: organizationId }, data: { ...CLEARED_LOGO, logoAutoFetch: false, logoFetchRequestedAt: null, logoError: null } });
    await audit(tx, ctx, { action: "organization.logo_remove", entityType: "organization", entityId: organizationId, organizationId, metadata: { hadLogo: org.logoStorageKey !== null, source: org.logoSource } });
    return org.logoStorageKey;
  });
  if (previous) await storage().delete(previous).catch((err) => logger.warn({ err, storageKey: previous }, "Logodatei konnte nicht gelöscht werden"));
  return getLogoState(organizationId);
}

const CLEARED_LOGO = {
  logoStorageKey: null,
  logoMimeType: null,
  logoSizeBytes: null,
  logoSha256: null,
  logoSource: null,
  logoSourceUrl: null,
  logoDomain: null,
  logoUpdatedAt: null,
} satisfies Prisma.OrganizationUpdateInput;

async function getLogoState(organizationId: string) {
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId } });
  return organizationLogoInfo(org);
}

// ───────────── Suche ─────────────

/**
 * „Logo neu suchen“: sucht sofort (im Webprozess, mit denselben Schutzmaßnahmen wie der Worker) und meldet das
 * Ergebnis. Schaltet die automatische Suche wieder ein. Ein gefundenes Logo ersetzt auch ein hochgeladenes – die
 * Suche wurde ausdrücklich gewählt; ohne Fund bleibt ein vorhandenes Logo erhalten.
 */
export async function searchOrganizationLogo(ctx: Ctx, organizationId: string, now = new Date(), options: LogoSearchOptions = {}) {
  assertCan(ctx, "customer.write");
  assertOrgAccess(ctx, organizationId, "Kunde");
  if (!logoSearchEnabled()) throw new ConflictError("Die Logosuche im Internet ist für diese Installation ausgeschaltet (LOGO_FETCH_ENABLED=false). Logos lassen sich hochladen.");
  const org = await prisma.organization.findUnique({ where: { id: organizationId }, select: { domains: true } });
  if (!org) throw new NotFoundError("Kunde");
  try {
    const found = await findLogo(org.domains, options);
    await storeLogo(ctx, organizationId, { data: found.data, image: found.image, source: "FETCHED", sourceUrl: found.sourceUrl, domain: found.domain }, now);
    return { found: true as const, reason: null, logo: await getLogoState(organizationId) };
  } catch (err) {
    if (!(err instanceof LogoFetchError)) throw err;
    await prisma.$transaction(async (tx) => {
      await tx.organization.update({ where: { id: organizationId }, data: { logoAutoFetch: true, logoFetchRequestedAt: null, logoCheckedAt: now, logoError: err.message.slice(0, 500) } });
      await audit(tx, ctx, { action: "organization.logo_fetch", entityType: "organization", entityId: organizationId, organizationId, metadata: { found: false, reason: err.message.slice(0, 500) } });
    });
    return { found: false as const, reason: err.message, logo: await getLogoState(organizationId) };
  }
}

/**
 * Worker-Job `logos.fetch`: angeforderte Suchen erledigen und für Kunden ohne Logo höchstens alle `LOGO_RETRY_DAYS`
 * Tage einen neuen Versuch machen. Fehlschläge werden mit Zeitpunkt und Grund am Kunden vermerkt (kein Audit-Eintrag
 * je Fehlversuch); Erfolge werden protokolliert.
 */
export async function processLogoQueue(now = new Date(), options: LogoSearchOptions & { limit?: number; budgetMs?: number } = {}): Promise<{ found: number; failed: number }> {
  const result = { found: 0, failed: 0 };
  if (!logoSearchEnabled()) return result;
  const locked = await withAdvisoryLock("logos.fetch", async () => {
    const cutoff = new Date(now.getTime() - LOGO_RETRY_DAYS * 86_400_000);
    const candidates = await prisma.organization.findMany({
      where: {
        isActive: true,
        logoAutoFetch: true,
        NOT: { domains: { isEmpty: true } },
        OR: [{ logoSource: null }, { logoSource: "FETCHED" }],
        AND: [{ OR: [{ logoFetchRequestedAt: { not: null } }, { logoStorageKey: null, OR: [{ logoCheckedAt: null }, { logoCheckedAt: { lt: cutoff } }] }] }],
      },
      orderBy: [{ logoFetchRequestedAt: { sort: "asc", nulls: "last" } }, { logoCheckedAt: { sort: "asc", nulls: "first" } }, { id: "asc" }],
      take: options.limit ?? JOB_BATCH,
      select: { id: true, domains: true, logoStorageKey: true, logoDomain: true, logoSource: true, logoFetchRequestedAt: true },
    });
    const started = Date.now();
    for (const org of candidates) {
      if (Date.now() - started > (options.budgetMs ?? JOB_BUDGET_MS)) break;
      // Übernommen wird nur, wenn sich am Kunden inzwischen nichts Wesentliches geändert hat (Hochladen, Entfernen, neue Anforderung).
      const unchanged: Prisma.OrganizationWhereInput = { logoAutoFetch: true, logoStorageKey: org.logoStorageKey, logoFetchRequestedAt: org.logoFetchRequestedAt, OR: [{ logoSource: null }, { logoSource: "FETCHED" }] };
      try {
        const found = await findLogo(org.domains, options);
        const stored = await storeLogo(workerCtx(), org.id, { data: found.data, image: found.image, source: "FETCHED", sourceUrl: found.sourceUrl, domain: found.domain }, now, unchanged);
        if (stored) result.found++;
      } catch (err) {
        if (!(err instanceof LogoFetchError)) {
          logger.error({ err, organizationId: org.id }, "Logosuche fehlgeschlagen");
        }
        const reason = err instanceof LogoFetchError ? err.message : "Interner Fehler bei der Logosuche.";
        // Stammt ein vorhandenes, gefundenes Logo von einer Domain, die der Kunde nicht mehr hat, wird es entfernt.
        const stale = org.logoStorageKey !== null && org.logoSource === "FETCHED" && (!org.logoDomain || !logoDomains(org.domains).includes(org.logoDomain));
        const updated = await prisma.organization.updateMany({
          where: { id: org.id, ...unchanged },
          data: { logoCheckedAt: now, logoError: reason.slice(0, 500), logoFetchRequestedAt: null, ...(stale ? CLEARED_LOGO : {}) },
        });
        if (stale && updated.count > 0) await storage().delete(org.logoStorageKey!).catch(() => undefined);
        result.failed++;
      }
    }
  });
  if (!locked.acquired) logger.debug("Logosuche läuft bereits in einem anderen Prozess");
  return result;
}
