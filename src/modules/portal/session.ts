import { randomBytes } from "node:crypto";
import type { AuthMethod } from "@/generated/prisma/enums";
import type { PortalContact } from "@/lib/context";
import { prisma, type Db } from "@/lib/db";
import { env } from "@/lib/env";
import { effectiveLanguage, type Lang } from "@/lib/language";
import { PORTAL_SESSION_COOKIE, PORTAL_SESSION_COOKIE_SECURE } from "@/lib/portal-host";
import { hashToken } from "@/modules/auth/session";

/**
 * Sitzungen im Kundenportal – vollständig getrennt von den Sitzungen der Mitarbeiter: eigene Tabelle (`PortalSession`),
 * eigenes Cookie (unter HTTPS „__Host-sd_portal“: nur für den Host des Portals, nie für Subdomains, nur über HTTPS).
 * Ein Token der einen Art wird von der anderen nie angenommen.
 *
 * Laufzeit: gleitend `PORTAL_SESSION_TTL_HOURS` (Standard 4) ohne Aktivität, höchstens `PORTAL_SESSION_MAX_HOURS`
 * (Standard 24) ab der Anmeldung. Entzogener Zugang, deaktivierter Ansprechpartner oder Kunde beenden die Sitzung sofort.
 */

const TOUCH_INTERVAL_MS = 5 * 60 * 1000;
/** Gleichzeitige Sitzungen je Ansprechpartner (Büro, Zuhause, Telefon … mit Reserve). */
export const MAX_SESSIONS_PER_CONTACT = 5;

function secure(): boolean {
  return env().portal.origin.startsWith("https://");
}

export function portalCookieName(): string {
  return secure() ? PORTAL_SESSION_COOKIE_SECURE : PORTAL_SESSION_COOKIE;
}

export function portalCookieOptions(expires?: Date) {
  return { httpOnly: true, sameSite: "lax" as const, secure: secure(), path: "/", ...(expires ? { expires } : {}) };
}

export async function createPortalSession(input: { contactId: string; authMethod: AuthMethod; ip?: string | null; userAgent?: string | null }) {
  const token = randomBytes(32).toString("base64url");
  const now = Date.now();
  const e = env();
  const expiresAt = new Date(now + Math.min(e.PORTAL_SESSION_TTL_HOURS, e.PORTAL_SESSION_MAX_HOURS) * 3_600_000);
  const cookieExpiresAt = new Date(now + e.PORTAL_SESSION_MAX_HOURS * 3_600_000);
  await prisma.portalSession.create({
    data: { tokenHash: hashToken(token), contactId: input.contactId, authMethod: input.authMethod, ip: input.ip ?? null, userAgent: input.userAgent?.slice(0, 300) ?? null, expiresAt },
  });
  // Höchstens MAX_SESSIONS_PER_CONTACT gleichzeitige Sitzungen: die ältesten enden (Geräte, an denen niemand mehr sitzt).
  const keep = await prisma.portalSession.findMany({ where: { contactId: input.contactId }, orderBy: { createdAt: "desc" }, take: MAX_SESSIONS_PER_CONTACT, select: { id: true } });
  if (keep.length === MAX_SESSIONS_PER_CONTACT) await prisma.portalSession.deleteMany({ where: { contactId: input.contactId, id: { notIn: keep.map((s) => s.id) } } });
  await prisma.contact.update({ where: { id: input.contactId }, data: { portalLastLoginAt: new Date(now) } });
  return { token, expiresAt, cookieExpiresAt };
}

export async function destroyPortalSession(token: string): Promise<void> {
  await prisma.portalSession.deleteMany({ where: { tokenHash: hashToken(token) } });
}

/** Beendet alle Portal-Sitzungen eines Ansprechpartners (Zugang entzogen, E-Mail-Adresse geändert, deaktiviert). */
export async function revokePortalSessions(db: Db, contactId: string): Promise<number> {
  // Auch offene Anmelde-E-Mails verlieren ihre Gültigkeit (z. B. an die alte Adresse gesendet).
  await db.portalLoginCode.deleteMany({ where: { contactId } });
  return (await db.portalSession.deleteMany({ where: { contactId } })).count;
}

export function contactDisplayName(c: { firstName: string | null; lastName: string }): string {
  return [c.firstName, c.lastName].filter(Boolean).join(" ");
}

/** `language`: Sprache des Ansprechpartners (eigene, sonst Standard seines Kunden) – Vorgabe für das Portal. */
export type ResolvedPortalSession = { contact: PortalContact & { organizationName: string; language: Lang }; expiresAt: Date };

/** Löst ein Token auf. null bei unbekannter oder abgelaufener Sitzung und bei entzogenem Zugang. */
export async function resolvePortalSession(token: string | undefined | null): Promise<ResolvedPortalSession | null> {
  if (!token) return null;
  const session = await prisma.portalSession.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { contact: { include: { organization: { select: { name: true, isActive: true, defaultLanguage: true } } } } },
  });
  if (!session) return null;
  const now = Date.now();
  const e = env();
  const absoluteEnd = session.createdAt.getTime() + e.PORTAL_SESSION_MAX_HOURS * 3_600_000;
  const c = session.contact;
  if (session.expiresAt.getTime() <= now || absoluteEnd <= now || !c.portalAccess || !c.isActive || !c.organization.isActive || !c.email) {
    await prisma.portalSession.deleteMany({ where: { id: session.id } });
    return null;
  }
  let expiresAt = session.expiresAt;
  if (now - session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
    expiresAt = new Date(Math.min(now + e.PORTAL_SESSION_TTL_HOURS * 3_600_000, absoluteEnd));
    await prisma.portalSession.updateMany({ where: { id: session.id }, data: { lastSeenAt: new Date(now), expiresAt } });
  }
  return {
    contact: {
      id: c.id,
      organizationId: c.organizationId,
      organizationName: c.organization.name,
      name: contactDisplayName(c),
      email: c.email,
      seesAllCompanyTickets: c.portalSeesAllCompanyTickets,
      language: effectiveLanguage(c.language, c.organization.defaultLanguage),
    },
    expiresAt,
  };
}

export async function deleteExpiredPortalSessions(now = new Date()): Promise<number> {
  return (await prisma.portalSession.deleteMany({ where: { expiresAt: { lt: now } } })).count;
}
