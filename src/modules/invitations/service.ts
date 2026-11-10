import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { ConflictError, NotFoundError } from "@/lib/errors";
import { escapeHtml } from "@/lib/html";
import { effectiveLanguage, type Lang } from "@/lib/language";
import { logger } from "@/lib/logger";
import { portalHref } from "@/lib/portal-host";
import { audit } from "@/modules/audit/audit";
import { assertCan, assertOrgAccess, requireUser } from "@/modules/auth/permissions";
import { AUTO_RESPONSE_SUPPRESS_HEADER } from "@/modules/mail/graph";
import { graphClient, mailConfig } from "@/modules/mail/mailbox";
import { issueLoginCode } from "@/modules/portal/email-login";
import { contactDisplayName } from "@/modules/portal/session";

/**
 * Einladungen per E-Mail – nur auf ausdrücklichen Klick, gesendet aus dem Support-Postfach (Microsoft Graph).
 *
 *  - Mitarbeiter: Adresse des ServiceDesk und Hinweis auf die Anmeldung mit dem Microsoft-Konto. Kein Passwort, kein
 *    Token – der Zugang selbst entsteht durch das Anlegen in der Verwaltung.
 *  - Ansprechpartner (Kundenportal): Adresse des Portals und ein persönlicher Anmeldelink, 7 Tage gültig und einmal
 *    verwendbar (wie die Anmeldung per E-Mail, nur mit längerer Gültigkeit). Deutsch oder Englisch.
 */

/** Gültigkeit des Anmeldelinks in einer Portal-Einladung. */
export const PORTAL_INVITE_TTL_MS = 7 * 24 * 60 * 60_000;

export function invitationsAvailable(): boolean {
  return mailConfig() !== null;
}

function assertMail(): void {
  if (!invitationsAvailable()) throw new ConflictError("Einladungen werden über das Support-Postfach gesendet – die E-Mail-Anbindung ist nicht eingerichtet (Verwaltung → E-Mail).");
}

const p = (text: string, style = "font:15px/1.5 sans-serif;margin:0 0 14px") => `<p style="${style}">${escapeHtml(text)}</p>`;
const button = (href: string, label: string) =>
  `<p style="margin:0 0 18px"><a href="${escapeHtml(href)}" style="display:inline-block;background:#0b5cad;color:#fff;font:600 15px sans-serif;padding:12px 22px;border-radius:999px;text-decoration:none">${escapeHtml(label)}</a></p>`;

export function staffInviteContent(input: { name: string; inviter: string; url: string; email: string }): { subject: string; bodyHtml: string } {
  return {
    subject: "Einladung zum xperteer ServiceDesk",
    bodyHtml: [
      p(`Hallo ${input.name},`),
      p(`${input.inviter} hat Sie zum xperteer ServiceDesk eingeladen. Dort bearbeiten Sie Tickets, Zeiten und Kunden.`),
      button(input.url, "ServiceDesk öffnen"),
      p(`Melden Sie sich mit „Mit Microsoft anmelden“ und Ihrem Microsoft-365-Konto ${input.email} an – ein eigenes Passwort gibt es nicht.`, "font:14px/1.5 sans-serif;margin:0 0 10px;color:#555"),
      p(`Adresse: ${input.url}`, "font:13px/1.5 sans-serif;margin:0;color:#777"),
    ].join(""),
  };
}

const PORTAL_TEXT: Record<Lang, { subject: string; hello: (n: string) => string; intro: (inviter: string) => string; features: string; button: string; validity: string; later: (url: string) => string }> = {
  DE: {
    subject: "Ihr Zugang zum xperteer Kundenportal",
    hello: (n) => `Guten Tag ${n},`,
    intro: (inviter) => `${inviter} von xperteer hat Ihnen den Zugang zum xperteer Kundenportal eingerichtet.`,
    features: "Dort eröffnen Sie Tickets, sehen den Stand und unsere Antworten und finden Lösungen in der Wissensdatenbank.",
    button: "Jetzt anmelden",
    validity: "Der Knopf meldet Sie direkt an – er gilt 7 Tage und einmal.",
    later: (url) => `Später melden Sie sich unter ${url} an: mit Ihrem Microsoft-365-Konto oder mit einem Anmeldelink per E-Mail.`,
  },
  EN: {
    subject: "Your access to the xperteer Customer Portal",
    hello: (n) => `Hello ${n},`,
    intro: (inviter) => `${inviter} from xperteer has set up your access to the xperteer Customer Portal.`,
    features: "There you can open tickets, follow their status and our replies, and find solutions in the knowledge base.",
    button: "Sign in now",
    validity: "The button signs you in directly – it is valid for 7 days and can be used once.",
    later: (url) => `Later, sign in at ${url}: with your Microsoft 365 account or with a sign-in link by email.`,
  },
};

export function portalInviteContent(input: { name: string; inviter: string; link: string; portalUrl: string; language: Lang }): { subject: string; bodyHtml: string } {
  const t = PORTAL_TEXT[input.language];
  return {
    subject: t.subject,
    bodyHtml: [
      p(t.hello(input.name)),
      p(t.intro(input.inviter)),
      p(t.features),
      button(input.link, t.button),
      p(t.validity, "font:13px/1.5 sans-serif;margin:0 0 6px;color:#555"),
      p(t.later(input.portalUrl), "font:13px/1.5 sans-serif;margin:0;color:#777"),
    ].join(""),
  };
}

/** Mitarbeiter einladen (Verwaltung → Benutzer). */
export async function inviteUser(ctx: Ctx, userId: string) {
  assertCan(ctx, "user.manage");
  const actor = requireUser(ctx);
  assertMail();
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new NotFoundError("Benutzer");
  if (!user.isActive) throw new ConflictError("Der Benutzer ist deaktiviert – bitte zuerst aktivieren.");
  const url = env().APP_URL.replace(/\/+$/, "");
  const content = staffInviteContent({ name: user.name, inviter: actor.name, url, email: user.email });
  try {
    await graphClient().sendMail({ to: user.email, subject: content.subject, bodyHtml: content.bodyHtml }, `invite:user:${user.id}`, [AUTO_RESPONSE_SUPPRESS_HEADER]);
  } catch (err) {
    logger.error({ err, userId }, "Einladung an Mitarbeiter nicht gesendet");
    throw new ConflictError("Die Einladung konnte nicht gesendet werden. Bitte später erneut versuchen (Verwaltung → E-Mail zeigt den Zustand des Postfachs).");
  }
  const invitedAt = new Date();
  await prisma.user.update({ where: { id: user.id }, data: { invitedAt } });
  await audit(prisma, ctx, { action: "user.invite", entityType: "user", entityId: user.id, metadata: { email: user.email } });
  return { invitedAt };
}

/** Ansprechpartner zum Kundenportal einladen – nur mit freigeschaltetem Zugang und E-Mail-Adresse. */
export async function invitePortalContact(ctx: Ctx, contactId: string) {
  assertCan(ctx, "customer.write");
  const actor = requireUser(ctx);
  assertMail();
  const contact = await prisma.contact.findUnique({ where: { id: contactId }, include: { organization: { select: { isActive: true, defaultLanguage: true } } } });
  if (!contact) throw new NotFoundError("Ansprechpartner");
  assertOrgAccess(ctx, contact.organizationId, "Ansprechpartner");
  if (!contact.portalAccess) throw new ConflictError("Zuerst „Zugang zum Kundenportal“ einschalten.");
  if (!contact.email) throw new ConflictError("Der Ansprechpartner hat keine E-Mail-Adresse.");
  if (!contact.isActive || !contact.organization.isActive) throw new ConflictError("Ansprechpartner oder Kunde ist inaktiv – keine Einladung möglich.");
  // Dieselbe Adresse bei mehreren freigeschalteten Ansprechpartnern: Die Anmeldung wäre nicht eindeutig.
  const duplicates = await prisma.contact.count({ where: { email: { equals: contact.email, mode: "insensitive" }, portalAccess: true, isActive: true, organization: { isActive: true } } });
  if (duplicates > 1) throw new ConflictError("Diese E-Mail-Adresse ist bei mehreren Kunden für das Portal freigeschaltet – die Anmeldung wäre nicht eindeutig.");

  const portal = env().portal;
  const home = portalHref("/", portal.pathPrefix);
  const { row, link } = await issueLoginCode(contact.id, PORTAL_INVITE_TTL_MS, home, ctx.ip, { withCode: false });
  const language = effectiveLanguage(contact.language, contact.organization.defaultLanguage);
  const content = portalInviteContent({ name: contactDisplayName(contact), inviter: actor.name, link, portalUrl: new URL(home, portal.origin).toString().replace(/\/$/, ""), language });
  try {
    await graphClient().sendMail({ to: contact.email, subject: content.subject, bodyHtml: content.bodyHtml }, `invite:contact:${row.id}`, [AUTO_RESPONSE_SUPPRESS_HEADER]);
  } catch (err) {
    logger.error({ err, contactId }, "Einladung zum Kundenportal nicht gesendet");
    await prisma.portalLoginCode.delete({ where: { id: row.id } }).catch(() => undefined);
    throw new ConflictError("Die Einladung konnte nicht gesendet werden. Bitte später erneut versuchen (Verwaltung → E-Mail zeigt den Zustand des Postfachs).");
  }
  const invitedAt = new Date();
  await prisma.contact.update({ where: { id: contact.id }, data: { portalInvitedAt: invitedAt } });
  await audit(prisma, ctx, { action: "contact.portal_invite", entityType: "contact", entityId: contact.id, organizationId: contact.organizationId, metadata: { email: contact.email, language } });
  return { invitedAt };
}
