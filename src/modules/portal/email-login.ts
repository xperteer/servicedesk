import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { contactCtx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { escapeHtml } from "@/lib/html";
import type { Lang } from "@/lib/language";
import { logger } from "@/lib/logger";
import { portalHref } from "@/lib/portal-host";
import { RateLimiter } from "@/lib/rate-limit";
import { TooManyRequestsError, UnauthorizedError } from "@/lib/errors";
import { audit } from "@/modules/audit/audit";
import { hashToken } from "@/modules/auth/session";
import { AUTO_RESPONSE_SUPPRESS_HEADER } from "@/modules/mail/graph";
import { graphClient, mailConfig } from "@/modules/mail/mailbox";
import { contactDisplayName } from "./session";

/**
 * Anmeldung im Kundenportal ohne Microsoft-Konto: Der Ansprechpartner gibt seine E-Mail-Adresse ein und erhält eine
 * E-Mail mit einem Anmeldelink und einem sechsstelligen Code (15 Minuten gültig, einmal verwendbar).
 *
 *  - Zugang wie bei Microsoft: nur Ansprechpartner mit „Zugang zum Kundenportal“, aktiv, bei einem aktiven Kunden, und
 *    nur, wenn die Adresse genau einem solchen Ansprechpartner gehört. Keine Selbstregistrierung.
 *  - Die Antwort verrät nie, ob es die Adresse gibt („Falls die Adresse freigeschaltet ist, erhalten Sie …“).
 *  - Gespeichert sind nur Hashes. Der Link öffnet eine Seite mit „Anmelden“ – erst der Klick meldet an, damit
 *    Sicherheitsfilter, die Links in E-Mails vorab aufrufen, ihn nicht verbrauchen.
 *  - Grenzen: 3 E-Mails je Adresse in 15 Minuten, 5 falsche Codes je E-Mail, höchstens 10 falsche Codes je
 *    Ansprechpartner in 24 Stunden (danach geht nur noch der Link), dazu die Grenze je IP-Adresse.
 *  - Falsche Codes sperren nur die Code-Eingabe – nie den Link aus der E-Mail oder eine Einladung. Sonst könnte jeder,
 *    der eine Adresse kennt, die Anmeldung ihres Inhabers verhindern.
 *  - Einladungen enthalten nur den Link; zu ihnen gibt es keinen Code, der sich raten ließe.
 *  - Die Anfrage antwortet sofort und immer gleich; geprüft und gesendet wird danach im Hintergrund. So verrät weder die
 *    Antwortzeit noch ein Versandfehler, ob eine Adresse freigeschaltet ist.
 *  - Versand über das Support-Postfach (Microsoft Graph) – ohne eingerichtetes Postfach gibt es diese Anmeldung nicht.
 */

const CODE_TTL_MS = 15 * 60_000;
const MAX_CODE_ATTEMPTS = 5;
export const emailLoginLimiter = new RateLimiter(3, 15 * 60_000);
/** Falsche Codes je Ansprechpartner: 10 in 24 Stunden – über alle angeforderten E-Mails hinweg. */
export const MAX_CODE_FAILURES_PER_DAY = 10;
export const codeFailureLimiter = new RateLimiter(MAX_CODE_FAILURES_PER_DAY, 24 * 60 * 60_000);

/** Laufende Zustellungen (Prüfung und Versand im Hintergrund) – Tests warten mit `emailLoginIdle()` darauf. */
const pending = new Set<Promise<void>>();
export async function emailLoginIdle(): Promise<void> {
  while (pending.size) await Promise.all([...pending]);
}

export function emailLoginAvailable(): boolean {
  return mailConfig() !== null;
}

function codeHash(id: string, code: string): string {
  return createHash("sha256").update(`portal-login:${id}:${code}`).digest("hex");
}

function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Der eine freigeschaltete Ansprechpartner zu einer Adresse – sonst null (keiner, gesperrt, mehrdeutig). */
async function eligibleContact(email: string) {
  const matches = await prisma.contact.findMany({
    where: { email: { equals: email, mode: "insensitive" }, portalAccess: true, isActive: true, organization: { isActive: true } },
    include: { organization: { select: { name: true } } },
  });
  return matches.length === 1 ? matches[0]! : null;
}

const TEXT: Record<Lang, { subject: string; hello: (name: string) => string; intro: string; button: string; code: string; validity: string; ignore: string }> = {
  DE: {
    subject: "Ihr Anmeldelink für das xperteer Kundenportal",
    hello: (name) => `Guten Tag ${name},`,
    intro: "Sie haben die Anmeldung im xperteer Kundenportal angefordert. Klicken Sie auf den Knopf – oder geben Sie den Code auf der Anmeldeseite ein.",
    button: "Im Kundenportal anmelden",
    code: "Ihr Code",
    validity: "Link und Code gelten 15 Minuten und nur einmal.",
    ignore: "Sie haben das nicht angefordert? Dann ignorieren Sie diese E-Mail – ohne Link oder Code ist keine Anmeldung möglich.",
  },
  EN: {
    subject: "Your sign-in link for the xperteer Customer Portal",
    hello: (name) => `Hello ${name},`,
    intro: "You requested to sign in to the xperteer Customer Portal. Click the button – or enter the code on the sign-in page.",
    button: "Sign in to the Customer Portal",
    code: "Your code",
    validity: "The link and code are valid for 15 minutes and can be used once.",
    ignore: "You did not request this? Simply ignore this email – nobody can sign in without the link or code.",
  },
};

export function loginMailContent(input: { name: string; link: string; code: string; language: Lang }): { subject: string; bodyHtml: string } {
  const t = TEXT[input.language];
  const bodyHtml = [
    `<p style="font:15px/1.5 sans-serif;margin:0 0 12px">${escapeHtml(t.hello(input.name))}</p>`,
    `<p style="font:15px/1.5 sans-serif;margin:0 0 18px">${escapeHtml(t.intro)}</p>`,
    `<p style="margin:0 0 18px"><a href="${escapeHtml(input.link)}" style="display:inline-block;background:#0b5cad;color:#fff;font:600 15px sans-serif;padding:12px 22px;border-radius:999px;text-decoration:none">${escapeHtml(t.button)}</a></p>`,
    `<p style="font:14px/1.5 sans-serif;margin:0 0 4px;color:#555">${escapeHtml(t.code)}:</p>`,
    `<p style="font:600 26px/1.2 monospace;letter-spacing:6px;margin:0 0 18px">${escapeHtml(input.code)}</p>`,
    `<p style="font:13px/1.5 sans-serif;margin:0 0 6px;color:#555">${escapeHtml(t.validity)}</p>`,
    `<p style="font:13px/1.5 sans-serif;margin:0;color:#777">${escapeHtml(t.ignore)}</p>`,
  ].join("");
  return { subject: t.subject, bodyHtml };
}

/**
 * Anmeldung per E-Mail anfordern. Antwortet immer gleich – ob die Adresse freigeschaltet ist, erfährt nur ihr Inhaber.
 * `returnTo` ist bereits geprüft (safePortalReturnTo) und landet im Link.
 */
export async function requestEmailLogin(input: { email: string; returnTo: string; language: Lang }, meta: { ip?: string; requestId?: string }): Promise<{ sent: true }> {
  if (!emailLoginAvailable()) throw new UnauthorizedError("Die Anmeldung per E-Mail ist nicht eingerichtet.");
  const email = normalizeEmail(input.email);
  if (!emailLoginLimiter.take(email)) throw new TooManyRequestsError("Für diese Adresse wurden in kurzer Zeit schon mehrere E-Mails angefordert. Bitte prüfen Sie Ihr Postfach oder warten Sie einige Minuten.");
  // Ab hier im Hintergrund: Die Antwort ist für jede Adresse dieselbe und gleich schnell.
  const task: Promise<void> = deliverEmailLogin(email, input, meta)
    .catch((err: unknown) => logger.error({ err }, "Anmelde-E-Mail für das Kundenportal: Zustellung fehlgeschlagen"))
    .finally(() => pending.delete(task));
  pending.add(task);
  return { sent: true };
}

async function deliverEmailLogin(email: string, input: { returnTo: string; language: Lang }, meta: { ip?: string; requestId?: string }): Promise<void> {
  const contact = await eligibleContact(email);
  if (!contact) {
    await audit(prisma, { actorType: "SYSTEM", user: null, scope: { kind: "all" }, ip: meta.ip, requestId: meta.requestId }, { action: "portal.login_denied", entityType: "contact", entityId: "unbekannt", metadata: { reason: "email_unknown", method: "EMAIL", email } }).catch(() => undefined);
    return;
  }
  const { row, code, link } = await issueLoginCode(contact.id, CODE_TTL_MS, input.returnTo, meta.ip);
  const language: Lang = contact.language ?? input.language;
  const content = loginMailContent({ name: contactDisplayName(contact), link, code: code!, language });
  try {
    await graphClient().sendMail({ to: contact.email!, subject: content.subject, bodyHtml: content.bodyHtml }, `portal-login:${row.id}`, [AUTO_RESPONSE_SUPPRESS_HEADER]);
  } catch (err) {
    logger.error({ err, contactId: contact.id }, "Anmelde-E-Mail für das Kundenportal nicht gesendet");
    await prisma.portalLoginCode.delete({ where: { id: row.id } }).catch(() => undefined);
    return;
  }
  await audit(prisma, contactCtx({ id: contact.id, organizationId: contact.organizationId, name: contactDisplayName(contact), email: contact.email ?? "", seesAllCompanyTickets: contact.portalSeesAllCompanyTickets }, meta), {
    action: "portal.login_code",
    entityType: "contact",
    entityId: contact.id,
    organizationId: contact.organizationId,
    metadata: {},
  });
}

/**
 * Link und Code für einen Ansprechpartner anlegen (nur Hashes gespeichert). Liefert den Link mit `returnTo` und den
 * Klartext-Code – beide nur zum Versand, nie gespeichert. `withCode: false` (Einladungen, 7 Tage gültig): nur der Link –
 * ein sechsstelliger Code über Tage wäre zu leicht zu raten.
 */
export async function issueLoginCode(contactId: string, ttlMs: number, returnTo: string, ip?: string, options: { withCode?: boolean } = {}) {
  const token = randomBytes(32).toString("base64url");
  const code = options.withCode === false ? null : String(randomInt(0, 1_000_000)).padStart(6, "0");
  const row = await prisma.portalLoginCode.create({ data: { contactId, tokenHash: hashToken(token), codeHash: "", expiresAt: new Date(Date.now() + ttlMs), ip: ip ?? null } });
  if (code) await prisma.portalLoginCode.update({ where: { id: row.id }, data: { codeHash: codeHash(row.id, code) } });
  const portal = env().portal;
  const link = new URL(`${portalHref("/anmelden/link", portal.pathPrefix)}?token=${encodeURIComponent(token)}&returnTo=${encodeURIComponent(returnTo)}`, portal.origin).toString();
  return { row, code, link };
}

const INVALID = "Der Link oder Code ist ungültig oder abgelaufen. Bitte fordern Sie eine neue E-Mail an.";

/** Prüft Link-Token bzw. Adresse + Code, verbraucht den Eintrag (einmalig) und liefert den Ansprechpartner. */
export async function redeemEmailLogin(input: { token: string } | { email: string; code: string }, now = new Date()) {
  let row;
  if ("token" in input) {
    row = await prisma.portalLoginCode.findUnique({ where: { tokenHash: hashToken(input.token) } });
  } else {
    const email = normalizeEmail(input.email);
    const contact = await eligibleContact(email);
    // Tagesgrenze der Fehlversuche erreicht: Der Code ist gesperrt, der Link aus der E-Mail gilt weiter.
    if (contact && codeFailureLimiter.limited(contact.id, now.getTime())) throw new UnauthorizedError(INVALID);
    // Offene Einträge mit Code (Einladungen haben keinen); Fehlversuche zählen für alle.
    const candidates = contact
      ? (await prisma.portalLoginCode.findMany({ where: { contactId: contact.id, usedAt: null, expiresAt: { gt: now }, attempts: { lt: MAX_CODE_ATTEMPTS }, NOT: { codeHash: "" } }, orderBy: { createdAt: "desc" }, take: 3 }))
      : [];
    row = candidates.find((c) => sameHash(c.codeHash, codeHash(c.id, input.code.trim()))) ?? null;
    if (!row) {
      if (contact) {
        if (candidates.length) await prisma.portalLoginCode.updateMany({ where: { id: { in: candidates.map((c) => c.id) } }, data: { attempts: { increment: 1 } } });
        codeFailureLimiter.take(contact.id, now.getTime());
        // Sperre erreicht: einmal protokollieren (Hinweis auf Durchprobieren).
        if (codeFailureLimiter.limited(contact.id, now.getTime())) {
          await audit(prisma, { actorType: "SYSTEM", user: null, scope: { kind: "all" } }, { action: "portal.login_denied", entityType: "contact", entityId: contact.id, organizationId: contact.organizationId, metadata: { reason: "code_locked", method: "EMAIL" } }).catch(() => undefined);
        }
      }
      throw new UnauthorizedError(INVALID);
    }
  }
  // Fehlversuche beim Code sperren nur die Code-Eingabe – der Link (Token) bleibt gültig.
  if (!row || row.usedAt || row.expiresAt <= now || (!("token" in input) && row.attempts >= MAX_CODE_ATTEMPTS)) throw new UnauthorizedError(INVALID);
  // Einmalig: nur der erste, der den Eintrag verbraucht, meldet sich an.
  const used = await prisma.portalLoginCode.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: now } });
  if (used.count !== 1) throw new UnauthorizedError(INVALID);
  const contact = await prisma.contact.findUnique({ where: { id: row.contactId }, include: { organization: { select: { name: true, isActive: true } } } });
  // Zugang inzwischen entzogen, Adresse geändert oder deaktiviert: keine Anmeldung.
  if (!contact || !contact.portalAccess || !contact.isActive || !contact.organization.isActive || !contact.email) throw new UnauthorizedError(INVALID);
  return { id: contact.id, organizationId: contact.organizationId, organizationName: contact.organization.name, name: contactDisplayName(contact), email: contact.email, seesAllCompanyTickets: contact.portalSeesAllCompanyTickets };
}

/** Aufräumen: seit mehr als einem Tag abgelaufene bzw. verwendete Einträge (Einladungen gelten 7 Tage). */
export async function deleteOldLoginCodes(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - 24 * 60 * 60_000);
  return (await prisma.portalLoginCode.deleteMany({ where: { OR: [{ expiresAt: { lt: cutoff } }, { usedAt: { lt: cutoff } }] } })).count;
}
