import type { z } from "zod";
import type { RemoteSession } from "@/generated/prisma/client";
import type { Ctx } from "@/lib/context";
import { prisma, withAdvisoryLock } from "@/lib/db";
import { env } from "@/lib/env";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { escapeHtml } from "@/lib/html";
import { effectiveLanguage, type Lang } from "@/lib/language";
import { logger } from "@/lib/logger";
import { decryptSecret, encryptSecret, secretBoxConfigured } from "@/lib/secret-box";
import { audit } from "@/modules/audit/audit";
import { assertCan, orgScopeWhere, requireUser } from "@/modules/auth/permissions";
import { assertNotInTrash } from "@/modules/tickets/trash";
import { describeTeamViewerError, summarizeConnections, TeamViewerClient, TeamViewerError } from "./client";
import { directSettingsSummary } from "./direct-service";
import type { createRemoteSessionSchema, teamViewerSettingsSchema, updateRemoteSessionSchema } from "./schemas";

/**
 * Fernwartung mit TeamViewer (docs/TEAMVIEWER.md).
 *
 *  - Verwaltung → TeamViewer: Skript-Token (verschlüsselt), Ein/Aus, Gruppe, Verbindungstest.
 *  - Am Ticket: „Fernwartung starten“ legt einen Servicefall an. An TeamViewer gehen nur Ticketnummer, Betreff sowie
 *    Name und E-Mail des Ansprechpartners – keine Inhalte. Der Link für den Kunden geht nie automatisch hinaus: Er
 *    kommt als Entwurf in den Antwort-Editor (Senden durch den Mitarbeiter) und – wenn gewünscht – ins Kundenportal.
 *  - Der Worker gleicht Zustand und Verbindungsberichte ab. Daraus entsteht ein Vorschlag für die Zeitbuchung, den der
 *    Mitarbeiter bestätigt; gebucht wird nie automatisch.
 */

export const TEAMVIEWER_SETTINGS_ID = "default";
export const TEAMVIEWER_TOKEN_PURPOSE = "teamviewer.token";
/** Abstand, in dem der Worker einen Servicefall höchstens abfragt. */
const SYNC_MIN_AGE_MS = 2 * 60_000;
/** Geschlossene Servicefälle werden noch so lange auf Verbindungsberichte geprüft (Berichte erscheinen verzögert). */
const SYNC_AFTER_CLOSE_MS = 24 * 60 * 60_000;
/** Offene Servicefälle ohne Rückmeldung von TeamViewer gelten nach dieser Zeit als erledigt (kein Abgleich mehr). */
const SYNC_MAX_AGE_MS = 14 * 24 * 60 * 60_000;
const SYNC_BATCH = 25;
/** Erneute Suche nach dem TeamViewer-Benutzer eines Mitarbeiters ohne Treffer frühestens nach einem Tag. */
const USER_LOOKUP_RETRY_MS = 24 * 60 * 60_000;

function client(token: string): TeamViewerClient {
  return new TeamViewerClient(token, env().TEAMVIEWER_API_BASE_URL);
}

async function loadSettings() {
  return prisma.teamViewerSettings.findUnique({
    where: { id: TEAMVIEWER_SETTINGS_ID },
  });
}

/** Token entschlüsseln; null, wenn keins hinterlegt ist. */
function tokenOf(row: { tokenEncrypted: string | null } | null): string | null {
  return row?.tokenEncrypted ? decryptSecret(row.tokenEncrypted, TEAMVIEWER_TOKEN_PURPOSE, "Das gespeicherte TeamViewer-Token") : null;
}

// ───────────────────────────── Verwaltung ─────────────────────────────

export async function getTeamViewerSettings(ctx: Ctx) {
  assertCan(ctx, "teamviewer.manage");
  const row = await loadSettings();
  const [openSessions, totalSessions, direct] = await Promise.all([prisma.remoteSession.count({ where: { state: "OPEN" } }), prisma.remoteSession.count(), directSettingsSummary()]);
  return {
    encryptionConfigured: secretBoxConfigured(),
    enabled: row?.enabled ?? false,
    /** Das Token selbst wird nie ausgeliefert – nur, dass es hinterlegt ist, und seine letzten vier Zeichen. */
    token: {
      stored: Boolean(row?.tokenEncrypted),
      last4: row?.tokenEncrypted ? row.tokenLast4 : null,
      updatedAt: row?.tokenEncrypted ? row.tokenUpdatedAt : null,
    },
    groupName: row?.groupName ?? "ServiceDesk",
    reportsAvailable: row?.reportsAvailable ?? null,
    lastSyncAt: row?.lastSyncAt ?? null,
    lastSyncError: row?.lastSyncError ?? null,
    openSessions,
    totalSessions,
    /** Direktverbindungen ohne Servicefall (docs/TEAMVIEWER.md). */
    direct: {
      enabled: row?.directConnections ?? true,
      minMinutes: row?.directMinMinutes ?? 2,
      syncedAt: row?.connectionsSyncedAt ?? null,
      error: row?.connectionsError ?? null,
      devicesAvailable: row?.devicesAvailable ?? null,
      ...direct,
    },
  };
}
export type TeamViewerSettingsView = Awaited<ReturnType<typeof getTeamViewerSettings>>;

export async function updateTeamViewerSettings(ctx: Ctx, patch: z.output<typeof teamViewerSettingsSchema>) {
  assertCan(ctx, "teamviewer.manage");
  const before = await loadSettings();
  const data: {
    tokenEncrypted?: string | null;
    tokenLast4?: string | null;
    tokenUpdatedAt?: Date | null;
    enabled?: boolean;
    groupName?: string;
    reportsAvailable?: boolean | null;
    directConnections?: boolean;
    directMinMinutes?: number;
  } = {};
  let tokenChange: "set" | "replaced" | "removed" | null = null;
  if (patch.token === null) {
    if (before?.tokenEncrypted) tokenChange = "removed";
    Object.assign(data, {
      tokenEncrypted: null,
      tokenLast4: null,
      tokenUpdatedAt: null,
      enabled: false,
      reportsAvailable: null,
    });
  } else if (patch.token !== undefined) {
    Object.assign(data, {
      tokenEncrypted: encryptSecret(patch.token, TEAMVIEWER_TOKEN_PURPOSE),
      tokenLast4: patch.token.slice(-4),
      tokenUpdatedAt: new Date(),
      reportsAvailable: null,
    });
    tokenChange = before?.tokenEncrypted ? "replaced" : "set";
    if (!before?.tokenEncrypted && patch.enabled === undefined) data.enabled = true;
  }
  if (patch.enabled !== undefined && patch.token !== null) data.enabled = patch.enabled;
  if (patch.groupName !== undefined) data.groupName = patch.groupName;
  if (patch.directConnections !== undefined) data.directConnections = patch.directConnections;
  if (patch.directMinMinutes !== undefined) data.directMinMinutes = patch.directMinMinutes;
  const tokenAfter = data.tokenEncrypted !== undefined ? data.tokenEncrypted : (before?.tokenEncrypted ?? null);
  if (data.enabled && !tokenAfter) throw new ValidationError("Zum Einschalten muss zuerst ein Skript-Token hinterlegt sein.");

  await prisma.teamViewerSettings.upsert({
    where: { id: TEAMVIEWER_SETTINGS_ID },
    create: { id: TEAMVIEWER_SETTINGS_ID, ...data },
    update: data,
  });
  // Ein anderes Token kann zu einem anderen TeamViewer-Konto gehören: Zuordnungen der Mitarbeiter neu ermitteln.
  if (tokenChange)
    await prisma.user.updateMany({
      where: {
        OR: [{ teamViewerUserId: { not: null } }, { teamViewerLookupAt: { not: null } }],
      },
      data: { teamViewerUserId: null, teamViewerLookupAt: null },
    });
  const metadata = {
    ...(tokenChange ? { token: tokenChange } : {}),
    ...(data.enabled !== undefined && data.enabled !== (before?.enabled ?? false) ? { enabled: data.enabled } : {}),
    ...(data.groupName !== undefined && data.groupName !== (before?.groupName ?? "ServiceDesk") ? { groupName: data.groupName } : {}),
    ...(data.directConnections !== undefined && data.directConnections !== ((before?.directConnections as boolean | undefined) ?? true) ? { directConnections: data.directConnections } : {}),
    ...(data.directMinMinutes !== undefined && data.directMinMinutes !== ((before?.directMinMinutes as number | undefined) ?? 2) ? { directMinMinutes: data.directMinMinutes } : {}),
  };
  // Protokolliert wird, DASS sich das Token geändert hat – nie das Token selbst.
  if (Object.keys(metadata).length > 0)
    await audit(prisma, ctx, {
      action: "teamviewer.settings_update",
      entityType: "teamviewer",
      entityId: TEAMVIEWER_SETTINGS_ID,
      metadata,
    });
  return getTeamViewerSettings(ctx);
}

export type TeamViewerTestStep = {
  step: string;
  ok: boolean | null;
  message: string;
};

/**
 * Verbindungstest mit dem gespeicherten Token – nur lesende Aufrufe; es wird kein Servicefall angelegt (das zählte bei
 * TeamViewer Business gegen die Grenze von 10 je Stunde).
 */
export async function testTeamViewerConnection(ctx: Ctx): Promise<{ ok: boolean; steps: TeamViewerTestStep[] }> {
  assertCan(ctx, "teamviewer.manage");
  const user = requireUser(ctx);
  const steps: TeamViewerTestStep[] = [];
  const finish = async () => {
    const ok = steps.every((s) => s.ok !== false);
    await audit(prisma, ctx, {
      action: "teamviewer.test",
      entityType: "teamviewer",
      entityId: TEAMVIEWER_SETTINGS_ID,
      metadata: {
        ok,
        failedStep: steps.find((s) => s.ok === false)?.step ?? null,
      },
    });
    return { ok, steps };
  };
  const row = await loadSettings();
  let token: string | null;
  try {
    token = tokenOf(row);
  } catch (err) {
    steps.push({
      step: "Skript-Token",
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    });
    return finish();
  }
  if (!token) {
    steps.push({
      step: "Skript-Token",
      ok: false,
      message: "Es ist kein Skript-Token hinterlegt.",
    });
    return finish();
  }
  steps.push({
    step: "Skript-Token",
    ok: true,
    message: `Hinterlegt, endet auf „…${row?.tokenLast4 ?? ""}“.`,
  });
  const tv = client(token);
  try {
    const valid = await tv.ping();
    steps.push(
      valid
        ? {
            step: "Anmeldung",
            ok: true,
            message: "TeamViewer hat das Token angenommen.",
          }
        : {
            step: "Anmeldung",
            ok: false,
            message: "TeamViewer meldet das Token als ungültig. Bitte ein neues Skript-Token erzeugen.",
          },
    );
    if (!valid) return finish();
  } catch (err) {
    steps.push({
      step: "Anmeldung",
      ok: false,
      message: describeTeamViewerError(err),
    });
    return finish();
  }
  try {
    const id = await tv.findUserIdByEmail(user.email);
    await prisma.user.update({
      where: { id: user.id },
      data: { teamViewerUserId: id, teamViewerLookupAt: new Date() },
    });
    steps.push(
      id
        ? {
            step: "Ihr TeamViewer-Benutzer",
            ok: true,
            message: `Gefunden – Servicefälle, die Sie anlegen, werden Ihnen in TeamViewer zugewiesen.`,
          }
        : {
            step: "Ihr TeamViewer-Benutzer",
            ok: null,
            message: `Kein TeamViewer-Benutzer mit der Adresse ${user.email}. Servicefälle erscheinen dann unzugewiesen in der Gruppe.`,
          },
    );
  } catch (err) {
    steps.push({
      step: "Ihr TeamViewer-Benutzer",
      ok: null,
      message: `${describeTeamViewerError(err)} Servicefälle erscheinen dann unzugewiesen in der Gruppe (Recht „Benutzerverwaltung: anzeigen“ fehlt).`,
    });
  }
  try {
    // Abfrage mit einem Code, den es nicht gibt: zeigt nur, ob Berichte überhaupt abrufbar sind.
    await tv.getConnections("s00-000-000");
    await prisma.teamViewerSettings.update({
      where: { id: TEAMVIEWER_SETTINGS_ID },
      data: { reportsAvailable: true },
    });
    steps.push({
      step: "Verbindungsberichte",
      ok: true,
      message: "Abrufbar – die Dauer der Fernwartung wird als Zeitvorschlag übernommen.",
    });
  } catch (err) {
    if (err instanceof TeamViewerError && err.kind === "forbidden") {
      await prisma.teamViewerSettings.update({
        where: { id: TEAMVIEWER_SETTINGS_ID },
        data: { reportsAvailable: false },
      });
      steps.push({
        step: "Verbindungsberichte",
        ok: null,
        message: "Nicht abrufbar (Lizenz oder Recht „Verbindungsberichte: anzeigen“ fehlt). Der Zeitvorschlag ergibt sich dann aus Anlegen und Beenden im ServiceDesk.",
      });
    } else {
      steps.push({
        step: "Verbindungsberichte",
        ok: null,
        message: describeTeamViewerError(err),
      });
    }
  }
  try {
    const devices = await tv.listDevices();
    await prisma.teamViewerSettings.update({ where: { id: TEAMVIEWER_SETTINGS_ID }, data: { devicesAvailable: true } });
    steps.push({ step: "Computerliste", ok: true, message: `Abrufbar (${devices.length} Geräte) – Direktverbindungen lassen sich über die TeamViewer-ID dem Kunden zuordnen.` });
  } catch (err) {
    const forbidden = err instanceof TeamViewerError && err.kind === "forbidden";
    if (forbidden) await prisma.teamViewerSettings.update({ where: { id: TEAMVIEWER_SETTINGS_ID }, data: { devicesAvailable: false } });
    steps.push({
      step: "Computerliste",
      ok: null,
      message: forbidden ? "Nicht abrufbar (Recht „Computer & Kontakte: anzeigen“ fehlt). Direktverbindungen werden dann über die TeamViewer-Gruppe oder von Hand zugeordnet." : describeTeamViewerError(err),
    });
  }
  return finish();
}

// ───────────────────────────── Servicefälle am Ticket ─────────────────────────────

async function loadTicketForRemote(ctx: Ctx, ref: string) {
  const ticket = await prisma.ticket.findFirst({
    where: {
      AND: [/^\d{1,9}$/.test(ref) ? { number: Number(ref) } : { id: ref }, orgScopeWhere(ctx)],
    },
    select: {
      id: true,
      number: true,
      subject: true,
      status: true,
      deletedAt: true,
      mergedIntoId: true,
      organizationId: true,
      organization: { select: { name: true, defaultLanguage: true } },
      contact: {
        select: {
          firstName: true,
          lastName: true,
          email: true,
          language: true,
        },
      },
    },
  });
  if (!ticket) throw new NotFoundError("Ticket");
  return ticket;
}

const INVITATION: Record<Lang, (link: string, name: string | null) => string> = {
  DE: (link, name) =>
    `<p>${name ? `Hallo ${escapeHtml(name)},` : "Guten Tag,"}</p><p>für die Fernwartung klicken Sie bitte auf den folgenden Link. TeamViewer QuickSupport startet bzw. wird heruntergeladen und verbindet sich automatisch mit uns – eine ID oder ein Kennwort müssen Sie nicht durchgeben.</p><p><a href="${escapeHtml(link)}">Fernwartung starten</a></p><p>Sobald Sie verbunden sind, melden wir uns. Sie sehen jederzeit, was wir tun, und können die Sitzung selbst beenden.</p>`,
  EN: (link, name) =>
    `<p>${name ? `Hello ${escapeHtml(name)},` : "Hello,"}</p><p>To start the remote support session, please click the link below. TeamViewer QuickSupport will start (or download) and connect to us automatically – you do not need to share an ID or password.</p><p><a href="${escapeHtml(link)}">Start remote support</a></p><p>We will get in touch as soon as you are connected. You can see everything we do and end the session at any time.</p>`,
};

/** Zeitvorschlag: Dauer aus den Verbindungsberichten, sonst von „Anlegen“ bis „Beenden“ im ServiceDesk. */
function timeSuggestion(
  s: RemoteSession,
  ticketNumber: number,
): {
  minutes: number;
  source: "report" | "servicedesk";
  workDate: Date;
  description: string;
} | null {
  const description = `Fernwartung (TeamViewer ${s.code}) zu #${ticketNumber}`;
  if (s.connectionMinutes && s.connectionStartedAt)
    return {
      minutes: s.connectionMinutes,
      source: "report",
      workDate: s.connectionStartedAt,
      description,
    };
  if (s.closedAt && s.connectionCount === 0) {
    const minutes = Math.round((s.closedAt.getTime() - s.createdAt.getTime()) / 60_000);
    if (minutes >= 1 && minutes <= 12 * 60)
      return {
        minutes,
        source: "servicedesk",
        workDate: s.createdAt,
        description,
      };
  }
  return null;
}

function toView(
  s: RemoteSession & {
    createdBy: { name: string };
    closedBy: { name: string } | null;
  },
  ticket: {
    number: number;
    contact: {
      firstName: string | null;
      lastName: string;
      language: Lang | null;
    } | null;
    organization: { defaultLanguage: Lang | null };
  },
  bookedCodes: ReadonlySet<string> = new Set(),
) {
  const lang = effectiveLanguage(ticket.contact?.language ?? null, ticket.organization.defaultLanguage ?? null);
  const name = ticket.contact ? [ticket.contact.firstName, ticket.contact.lastName].filter(Boolean).join(" ") : null;
  return {
    id: s.id,
    code: s.code,
    state: s.state,
    supporterLink: s.supporterLink,
    webSupporterLink: s.webSupporterLink,
    endCustomerLink: s.endCustomerLink,
    endCustomerName: s.endCustomerName,
    shownInPortal: s.shownInPortal,
    validUntil: s.validUntil,
    connection: s.connectionStartedAt
      ? {
          startedAt: s.connectionStartedAt,
          endedAt: s.connectionEndedAt,
          minutes: s.connectionMinutes,
          count: s.connectionCount,
        }
      : null,
    closedAt: s.closedAt,
    closedBy: s.closedBy?.name ?? null,
    createdAt: s.createdAt,
    createdBy: s.createdBy.name,
    syncError: s.syncError,
    /** Einladung für den Antwort-Editor (Entwurf; gesendet wird nur durch den Mitarbeiter). */
    invitation: {
      language: lang,
      html: INVITATION[lang](s.endCustomerLink, name),
    },
    timeSuggestion: timeSuggestion(s, ticket.number),
    /** Zum Ticket gibt es bereits eine Zeitbuchung, deren Tätigkeit den Sitzungscode nennt (z. B. aus dem Vorschlag übernommen). */
    timeBooked: bookedCodes.has(s.code),
  };
}
export type RemoteSessionView = ReturnType<typeof toView>;

const sessionInclude = {
  createdBy: { select: { name: true } },
  closedBy: { select: { name: true } },
} as const;

/** Sitzungscodes, die in Zeitbuchungen des Tickets genannt sind. */
async function bookedCodesFor(ticketId: string, codes: string[]): Promise<Set<string>> {
  if (codes.length === 0) return new Set();
  const entries = await prisma.timeEntry.findMany({
    where: {
      ticketId,
      OR: codes.map((code) => ({ description: { contains: code } })),
    },
    select: { description: true },
  });
  return new Set(codes.filter((code) => entries.some((e) => e.description.includes(code))));
}

/** Ist die Fernwartung eingerichtet und eingeschaltet? (Für die Anzeige des Knopfs.) */
async function availability(): Promise<{
  enabled: boolean;
  reason: string | null;
}> {
  const row = await loadSettings();
  if (!row?.tokenEncrypted)
    return {
      enabled: false,
      reason: "TeamViewer ist nicht eingerichtet (Verwaltung → TeamViewer).",
    };
  if (!row.enabled)
    return {
      enabled: false,
      reason: "Die Fernwartung mit TeamViewer ist ausgeschaltet (Verwaltung → TeamViewer).",
    };
  return { enabled: true, reason: null };
}

export async function listRemoteSessions(ctx: Ctx, ref: string) {
  assertCan(ctx, "ticket.read");
  const ticket = await loadTicketForRemote(ctx, ref);
  const [sessions, avail] = await Promise.all([
    prisma.remoteSession.findMany({
      where: { ticketId: ticket.id },
      orderBy: { createdAt: "desc" },
      take: 20,
      include: sessionInclude,
    }),
    availability(),
  ]);
  const booked = await bookedCodesFor(
    ticket.id,
    sessions.map((s) => s.code),
  );
  return { ...avail, sessions: sessions.map((s) => toView(s, ticket, booked)) };
}

export async function createRemoteSession(ctx: Ctx, ref: string, input: z.output<typeof createRemoteSessionSchema>) {
  assertCan(ctx, "ticket.write");
  const user = requireUser(ctx);
  const ticket = await loadTicketForRemote(ctx, ref);
  assertNotInTrash(ticket);
  if (ticket.status === "CLOSED" || ticket.mergedIntoId) throw new ConflictError("Für geschlossene Tickets lässt sich keine Fernwartung starten. Legen Sie ein Folgeticket an.");
  const row = await loadSettings();
  const avail = await availability();
  if (!avail.enabled) throw new ConflictError(avail.reason!);
  const token = tokenOf(row)!;
  const tv = client(token);

  // TeamViewer-Benutzer des Mitarbeiters (einmal ermitteln; ohne Treffer erst nach einem Tag erneut suchen).
  const me = await prisma.user.findUniqueOrThrow({
    where: { id: user.id },
    select: { email: true, teamViewerUserId: true, teamViewerLookupAt: true },
  });
  let assignedUserId = me.teamViewerUserId;
  if (!assignedUserId && (!me.teamViewerLookupAt || Date.now() - me.teamViewerLookupAt.getTime() > USER_LOOKUP_RETRY_MS)) {
    try {
      assignedUserId = await tv.findUserIdByEmail(me.email);
    } catch (err) {
      logger.info({ err: describeTeamViewerError(err) }, "teamviewer: Benutzer nicht ermittelt – Servicefall ohne Zuweisung");
    }
    await prisma.user.update({
      where: { id: user.id },
      data: {
        teamViewerUserId: assignedUserId,
        teamViewerLookupAt: new Date(),
      },
    });
  }

  const contact = ticket.contact;
  const name = contact ? [contact.firstName, contact.lastName].filter(Boolean).join(" ").slice(0, 100) : undefined;
  const email = contact?.email ?? undefined;
  // Nur Ticketnummer und Betreff – keine Inhalte der Unterhaltung.
  const description = `#${ticket.number} ${ticket.subject}`.slice(0, 200);
  let created;
  try {
    created = await tv.createSession({
      groupName: row!.groupName,
      description,
      endCustomer: { name, email },
      assignedUserId,
    });
  } catch (err) {
    // Eine falsche Zuweisung (z. B. Benutzer inzwischen entfernt) soll das Anlegen nicht verhindern.
    if (assignedUserId && err instanceof TeamViewerError && (err.kind === "request" || err.kind === "not_found")) {
      await prisma.user.update({
        where: { id: user.id },
        data: { teamViewerUserId: null, teamViewerLookupAt: new Date() },
      });
      created = await tv
        .createSession({
          groupName: row!.groupName,
          description,
          endCustomer: { name, email },
        })
        .catch((e: unknown) => {
          throw new ConflictError(describeTeamViewerError(e));
        });
    } else {
      throw new ConflictError(describeTeamViewerError(err));
    }
  }
  const session = await prisma.remoteSession
    .create({
      data: {
        ticketId: ticket.id,
        organizationId: ticket.organizationId,
        createdById: user.id,
        code: created.code,
        state: created.state,
        supporterLink: created.supporterLink,
        webSupporterLink: created.webSupporterLink,
        endCustomerLink: created.endCustomerLink,
        endCustomerName: name ?? null,
        endCustomerEmail: email ?? null,
        shownInPortal: input.showInPortal,
        validUntil: created.validUntil,
      },
      include: sessionInclude,
    })
    .catch(async (err: unknown) => {
      // Nicht gespeichert: den eben angelegten Servicefall wieder schließen, damit kein verwaister Link offen bleibt.
      await tv.closeSession(created.code).catch(() => undefined);
      throw err;
    });
  await audit(prisma, ctx, {
    action: "remote.create",
    entityType: "remote_session",
    entityId: session.id,
    organizationId: ticket.organizationId,
    ticketId: ticket.id,
    metadata: {
      code: session.code,
      showInPortal: input.showInPortal,
      assigned: Boolean(assignedUserId),
    },
  });
  return toView(session, ticket);
}

export async function updateRemoteSession(ctx: Ctx, ref: string, id: string, input: z.output<typeof updateRemoteSessionSchema>) {
  assertCan(ctx, "ticket.write");
  const user = requireUser(ctx);
  const ticket = await loadTicketForRemote(ctx, ref);
  assertNotInTrash(ticket);
  const session = await prisma.remoteSession.findFirst({
    where: { id, ticketId: ticket.id },
  });
  if (!session) throw new NotFoundError("Fernwartung");
  const data: {
    state?: "CLOSED";
    closedAt?: Date;
    closedById?: string;
    shownInPortal?: boolean;
  } = {};
  if (input.close && session.state === "OPEN") {
    const avail = await availability();
    if (!avail.enabled) throw new ConflictError(avail.reason!);
    try {
      await client(tokenOf(await loadSettings())!).closeSession(session.code);
    } catch (err) {
      // In TeamViewer bereits entfernt: im ServiceDesk trotzdem schließen.
      if (!(err instanceof TeamViewerError && err.kind === "not_found")) throw new ConflictError(describeTeamViewerError(err));
    }
    Object.assign(data, {
      state: "CLOSED",
      closedAt: new Date(),
      closedById: user.id,
    });
  }
  if (input.showInPortal !== undefined) data.shownInPortal = input.showInPortal;
  const updated = Object.keys(data).length
    ? await prisma.remoteSession.update({
        where: { id },
        data,
        include: sessionInclude,
      })
    : await prisma.remoteSession.findUniqueOrThrow({
        where: { id },
        include: sessionInclude,
      });
  if (data.state === "CLOSED") {
    await audit(prisma, ctx, {
      action: "remote.close",
      entityType: "remote_session",
      entityId: id,
      organizationId: ticket.organizationId,
      ticketId: ticket.id,
      metadata: { code: session.code },
    });
  } else if (data.shownInPortal !== undefined && data.shownInPortal !== session.shownInPortal) {
    await audit(prisma, ctx, {
      action: "remote.portal",
      entityType: "remote_session",
      entityId: id,
      organizationId: ticket.organizationId,
      ticketId: ticket.id,
      metadata: { code: session.code, shownInPortal: data.shownInPortal },
    });
  }
  return toView(updated, ticket, await bookedCodesFor(ticket.id, [updated.code]));
}

// ───────────────────────────── Kundenportal ─────────────────────────────

/** Offene, freigegebene Servicefälle eines Tickets für das Kundenportal (nur der Link für den Kunden). */
export async function portalRemoteSessions(ticketId: string) {
  const rows = await prisma.remoteSession.findMany({
    where: {
      ticketId,
      state: "OPEN",
      shownInPortal: true,
      OR: [{ validUntil: null }, { validUntil: { gt: new Date() } }],
    },
    orderBy: { createdAt: "desc" },
    take: 3,
    select: { id: true, endCustomerLink: true, createdAt: true },
  });
  return rows.map((r) => ({
    id: r.id,
    link: r.endCustomerLink,
    createdAt: r.createdAt,
  }));
}

// ───────────────────────────── Abgleich im Worker ─────────────────────────────

/**
 * Zustand und Verbindungsberichte der offenen (und kürzlich geschlossenen) Servicefälle abgleichen. Neue bzw. beendete
 * Verbindungen erscheinen im Verlauf des Tickets. Ohne Token oder ausgeschaltet: ohne Wirkung.
 */
export async function syncRemoteSessions(ctx: Ctx, now = new Date()): Promise<Record<string, number>> {
  const outcome = await withAdvisoryLock("teamviewer.sync", async (): Promise<Record<string, number>> => {
    const row = await loadSettings();
    if (!row?.tokenEncrypted || !row.enabled) return {};
    let token: string;
    try {
      token = tokenOf(row)!;
    } catch (err) {
      await prisma.teamViewerSettings.update({
        where: { id: TEAMVIEWER_SETTINGS_ID },
        data: {
          lastSyncAt: now,
          lastSyncError: err instanceof Error ? err.message : String(err),
        },
      });
      return { failed: 1 };
    }
    const tv = client(token);
    const due = await prisma.remoteSession.findMany({
      where: {
        createdAt: { gt: new Date(now.getTime() - SYNC_MAX_AGE_MS) },
        OR: [{ lastSyncedAt: null }, { lastSyncedAt: { lt: new Date(now.getTime() - SYNC_MIN_AGE_MS) } }],
        AND: [
          {
            OR: [
              { state: "OPEN" },
              {
                closedAt: {
                  gt: new Date(now.getTime() - SYNC_AFTER_CLOSE_MS),
                },
              },
            ],
          },
        ],
      },
      orderBy: { lastSyncedAt: { sort: "asc", nulls: "first" } },
      take: SYNC_BATCH,
    });
    const counts = {
      checked: 0,
      closed: 0,
      connected: 0,
      ended: 0,
      errors: 0,
    };
    let reportsAvailable = row.reportsAvailable;
    let lastError: string | null = null;
    for (const s of due) {
      counts.checked++;
      const data: Partial<RemoteSession> = {
        lastSyncedAt: now,
        syncError: null,
      };
      try {
        if (s.state === "OPEN") {
          const remote = await tv.getSession(s.code).catch((err: unknown) => {
            if (err instanceof TeamViewerError && err.kind === "not_found") return { state: "CLOSED" as const, validUntil: s.validUntil };
            throw err;
          });
          if (remote.state === "CLOSED") Object.assign(data, { state: "CLOSED", closedAt: now });
          if (remote.validUntil) data.validUntil = remote.validUntil;
        }
        if (reportsAvailable !== false) {
          try {
            const summary = summarizeConnections(await tv.getConnections(s.code), now);
            reportsAvailable = true;
            if (summary)
              Object.assign(data, {
                connectionStartedAt: summary.startedAt,
                connectionEndedAt: summary.endedAt,
                connectionMinutes: summary.minutes,
                connectionCount: summary.count,
              });
          } catch (err) {
            if (err instanceof TeamViewerError && err.kind === "forbidden") reportsAvailable = false;
            else throw err;
          }
        }
      } catch (err) {
        counts.errors++;
        lastError = describeTeamViewerError(err);
        data.syncError = lastError.slice(0, 500);
        // Token ungültig: weitere Abfragen sind zwecklos.
        await prisma.remoteSession.update({ where: { id: s.id }, data });
        if (err instanceof TeamViewerError && err.kind === "auth") break;
        continue;
      }
      await prisma.remoteSession.update({ where: { id: s.id }, data });
      const base = {
        entityType: "remote_session",
        entityId: s.id,
        organizationId: s.organizationId,
        ticketId: s.ticketId,
      } as const;
      if (data.state === "CLOSED") {
        counts.closed++;
        await audit(prisma, ctx, {
          ...base,
          action: "remote.close",
          metadata: { code: s.code, via: "teamviewer" },
        });
      }
      if (data.connectionStartedAt && !s.connectionStartedAt) {
        counts.connected++;
        await audit(prisma, ctx, {
          ...base,
          action: "remote.connected",
          metadata: {
            code: s.code,
            at: data.connectionStartedAt.toISOString(),
          },
        });
      }
      if (data.connectionEndedAt && (!s.connectionEndedAt || (data.connectionMinutes ?? 0) !== (s.connectionMinutes ?? 0))) {
        counts.ended++;
        await audit(prisma, ctx, {
          ...base,
          action: "remote.ended",
          metadata: {
            code: s.code,
            minutes: data.connectionMinutes,
            connections: data.connectionCount,
          },
        });
      }
    }
    await prisma.teamViewerSettings.update({
      where: { id: TEAMVIEWER_SETTINGS_ID },
      data: { lastSyncAt: now, lastSyncError: lastError, reportsAvailable },
    });
    return counts.checked ? counts : {};
  });
  return outcome.acquired ? outcome.result : {};
}
