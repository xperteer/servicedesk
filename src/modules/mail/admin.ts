import type { z } from "zod";
import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { ValidationError } from "@/lib/errors";
import { isEmptyHtml, sanitizeRichText } from "@/lib/html";
import { audit } from "@/modules/audit/audit";
import { assertCan, can, canTriageMail, orgScopeWhere, requireUser } from "@/modules/auth/permissions";
import { ACKNOWLEDGEMENT_INTERVAL_MINUTES, ACKNOWLEDGEMENT_PLACEHOLDERS, acknowledgementExample, cleanAcknowledgementHtml, DEFAULT_ACKNOWLEDGEMENT_HTML, DEFAULT_ACKNOWLEDGEMENT_HTML_EN } from "./acknowledgement";
import { SIGNATURE_PLACEHOLDERS } from "@/lib/signature-placeholders";
import { renderSignature, signatureAgent } from "./compose";
import { describeMailError, tokenRoles } from "./graph";
import { ensureMailbox, findConfiguredMailbox, graphClient, mailConfig, requireMailConfig } from "./mailbox";
import type { mailSettingsSchema } from "./schemas";

/** Zustand der E-Mail-Anbindung, Postfach-Einstellungen und Verbindungstest. */

/**
 * Zustand für alle angemeldeten Benutzer. Zähler richten sich nach dem Kundenumfang des Benutzers; nicht
 * zugeordnete und nicht verarbeitbare Eingänge zählen nur für Benutzer, die sie auch bearbeiten dürfen.
 */
export async function getMailStatus(ctx: Ctx) {
  requireUser(ctx);
  const config = mailConfig();
  const mailbox = await findConfiguredMailbox();
  const triage = canTriageMail(ctx);
  const tickets = can(ctx, "ticket.read");
  const scope = orgScopeWhere(ctx);
  const [unassigned, failedInbound, failedOutbound, queuedOutbound] = await Promise.all([
    triage ? prisma.mailMessage.count({ where: { direction: "INBOUND", status: "UNASSIGNED", ticketId: null, purgedAt: null } }) : 0,
    triage ? prisma.mailMessage.count({ where: { direction: "INBOUND", status: "FAILED", ticketId: null, purgedAt: null } }) : 0,
    // E-Mails von Tickets im Papierkorb zählen nicht mit.
    tickets ? prisma.mailMessage.count({ where: { direction: "OUTBOUND", status: "FAILED", ...scope, ticket: { is: { deletedAt: null } } } }) : 0,
    tickets ? prisma.mailMessage.count({ where: { direction: "OUTBOUND", status: { in: ["QUEUED", "SENDING"] }, ...scope, ticket: { is: { deletedAt: null } } } }) : 0,
  ]);
  return {
    /** false: `MAIL_MAILBOX` ist nicht gesetzt – kein Abruf, kein Versand. */
    enabled: config !== null,
    /** Darf der Benutzer nicht zugeordnete E-Mails bearbeiten (`/mail/inbox`)? */
    canTriage: triage,
    mailbox: config
      ? {
          address: config.mailbox,
          displayName: mailbox?.displayName ?? null,
          /** false: Ein Administrator hat die Anbindung pausiert – kein Abruf, kein Versand. */
          isActive: mailbox?.isActive ?? true,
          /** Letzte vollständige Synchronisation. */
          lastSyncAt: mailbox?.lastSyncAt ?? null,
          lastSyncError: mailbox?.lastSyncError ?? null,
          lastSyncErrorAt: mailbox?.lastSyncErrorAt ?? null,
          /** Ältere Nachrichten des Postfachs werden nicht importiert; null, solange der Worker das Postfach noch nicht eingerichtet hat. */
          syncFromAt: mailbox?.syncFromAt ?? null,
        }
      : null,
    counts: { unassigned, failedInbound, failedOutbound, queuedOutbound },
  };
}
export type MailStatus = Awaited<ReturnType<typeof getMailStatus>>;


export async function getMailSettings(ctx: Ctx) {
  assertCan(ctx, "mail.manage");
  const config = mailConfig();
  const mailbox = config ? await ensureMailbox() : null;
  return {
    enabled: config !== null,
    address: config?.mailbox ?? null,
    displayName: mailbox?.displayName ?? null,
    /** false = pausiert: kein Abruf, kein Versand; vorgemerkte E-Mails bleiben liegen. */
    isActive: mailbox?.isActive ?? true,
    signatureHtml: mailbox?.signatureHtml ?? null,
    /** Englische Fassung der Signatur (`null` = keine; englischsprachige Empfänger erhalten dann die deutsche). */
    signatureHtmlEn: mailbox?.signatureHtmlEn ?? null,
    /** Vorschau mit den Angaben des angemeldeten Benutzers. */
    signaturePreviewHtml: ctx.user ? renderSignature(mailbox?.signatureHtml, await signatureAgent(prisma, ctx.user)) : "",
    /** Angaben des angemeldeten Benutzers für die Vorschau der Platzhalter. */
    signatureAgent: ctx.user ? await signatureAgent(prisma, ctx.user) : null,
    placeholders: SIGNATURE_PLACEHOLDERS,
    /** Bisheriger öffentlicher Verlauf (höchstens 5 Nachrichten) als Zitat unter Antworten. */
    quoteHistory: mailbox?.quoteHistory ?? true,
    /** Nur lesbar: Nachrichten vor diesem Zeitpunkt werden nie importiert. */
    syncFromAt: mailbox?.syncFromAt ?? null,
    acknowledgement: {
      enabled: mailbox?.acknowledgementEnabled ?? false,
      /** Gespeicherter Text (`null` = noch keiner). Zum Einschalten muss ein Text gespeichert sein. */
      bodyHtml: mailbox?.acknowledgementHtml ?? null,
      /** Englische Fassung (optional). */
      bodyHtmlEn: mailbox?.acknowledgementHtmlEn ?? null,
      /** Auch bei von Mitarbeitern weitergeleiteten E-Mails senden (an den ursprünglichen Absender). Standard: aus. */
      staffForwards: mailbox?.acknowledgeStaffForwards ?? false,
      /** Vorschläge für den ersten Text (deutsch) bzw. die englische Fassung. */
      defaultBodyHtml: DEFAULT_ACKNOWLEDGEMENT_HTML,
      defaultBodyHtmlEn: DEFAULT_ACKNOWLEDGEMENT_HTML_EN,
      placeholders: ACKNOWLEDGEMENT_PLACEHOLDERS,
      /** Höchstens eine Bestätigung je Empfängeradresse in diesem Zeitraum. */
      intervalMinutes: ACKNOWLEDGEMENT_INTERVAL_MINUTES,
      /** Beispielwerte (Platzhalter ohne Klammern → Wert) und Betreff für die Vorschau. */
      example: acknowledgementExample(),
      exampleEn: acknowledgementExample("EN"),
    },
  };
}

/** Bereinigte Signatur; `null`, wenn sie leer ist. */
function cleanSignature(html: string | null): string | null {
  const clean = html === null ? "" : sanitizeRichText(html);
  return isEmptyHtml(clean) ? null : clean;
}
export type MailSettings = Awaited<ReturnType<typeof getMailSettings>>;

export async function updateMailSettings(ctx: Ctx, patch: z.output<typeof mailSettingsSchema>) {
  assertCan(ctx, "mail.manage");
  requireMailConfig();
  const mailbox = await ensureMailbox();
  const data: {
    displayName?: string | null;
    signatureHtml?: string | null;
    signatureHtmlEn?: string | null;
    isActive?: boolean;
    acknowledgementEnabled?: boolean;
    acknowledgementHtml?: string | null;
    acknowledgementHtmlEn?: string | null;
    acknowledgeStaffForwards?: boolean;
    quoteHistory?: boolean;
  } = {};
  if (patch.displayName !== undefined) data.displayName = patch.displayName;
  if (patch.isActive !== undefined) data.isActive = patch.isActive;
  if (patch.signatureHtml !== undefined) data.signatureHtml = cleanSignature(patch.signatureHtml);
  if (patch.signatureHtmlEn !== undefined) data.signatureHtmlEn = cleanSignature(patch.signatureHtmlEn);
  if (patch.acknowledgementHtml !== undefined) data.acknowledgementHtml = cleanAcknowledgementHtml(patch.acknowledgementHtml);
  if (patch.acknowledgementHtmlEn !== undefined) data.acknowledgementHtmlEn = cleanAcknowledgementHtml(patch.acknowledgementHtmlEn);
  if (patch.acknowledgementEnabled !== undefined) data.acknowledgementEnabled = patch.acknowledgementEnabled;
  if (patch.acknowledgeStaffForwards !== undefined) data.acknowledgeStaffForwards = patch.acknowledgeStaffForwards;
  if (patch.quoteHistory !== undefined) data.quoteHistory = patch.quoteHistory;
  const ackEnabled = data.acknowledgementEnabled ?? mailbox.acknowledgementEnabled;
  const ackHtml = data.acknowledgementHtml !== undefined ? data.acknowledgementHtml : mailbox.acknowledgementHtml;
  if (ackEnabled && !ackHtml) {
    throw new ValidationError("Für die Eingangsbestätigung ist noch kein Text hinterlegt. Bitte zuerst einen Text speichern.");
  }
  await prisma.mailbox.update({ where: { id: mailbox.id }, data });
  await audit(prisma, ctx, {
    action: "mail.settings_update",
    entityType: "mailbox",
    entityId: mailbox.id,
    metadata: {
      ...(data.displayName !== undefined && data.displayName !== mailbox.displayName ? { displayName: data.displayName } : {}),
      ...(data.isActive !== undefined && data.isActive !== mailbox.isActive ? { isActive: data.isActive } : {}),
      ...(data.quoteHistory !== undefined && data.quoteHistory !== mailbox.quoteHistory ? { quoteHistory: data.quoteHistory } : {}),
      ...(data.signatureHtml !== undefined && data.signatureHtml !== mailbox.signatureHtml ? { signatureChanged: true } : {}),
      ...(data.signatureHtmlEn !== undefined && data.signatureHtmlEn !== mailbox.signatureHtmlEn ? { signatureEnChanged: true } : {}),
      ...(data.acknowledgementHtmlEn !== undefined && data.acknowledgementHtmlEn !== mailbox.acknowledgementHtmlEn ? { acknowledgementTextEnChanged: true } : {}),
      ...(data.acknowledgementEnabled !== undefined && data.acknowledgementEnabled !== mailbox.acknowledgementEnabled ? { acknowledgementEnabled: data.acknowledgementEnabled } : {}),
      ...(data.acknowledgementHtml !== undefined && data.acknowledgementHtml !== mailbox.acknowledgementHtml ? { acknowledgementTextChanged: true } : {}),
      ...(data.acknowledgeStaffForwards !== undefined && data.acknowledgeStaffForwards !== mailbox.acknowledgeStaffForwards ? { acknowledgeStaffForwards: data.acknowledgeStaffForwards } : {}),
    },
  });
  return getMailSettings(ctx);
}

/** `ok: null` bedeutet: nicht prüfbar (weder bestätigt noch widerlegt). */
export type MailTestStep = { step: string; ok: boolean | null; message: string };

/**
 * Verbindungstest gegen Microsoft Graph mit echten Aufrufen: Anmeldung, Lesezugriff auf den Posteingang,
 * Schreibzugriff (Entwurf anlegen und sofort wieder löschen) und Plausibilität der Sendeberechtigung.
 * Es wird nichts gesendet – Graph bietet dafür keinen Probelauf; die Sendeberechtigung lässt sich deshalb nur
 * am Zugriffstoken ablesen.
 */
export async function testMailConnection(ctx: Ctx): Promise<{ ok: boolean; steps: MailTestStep[] }> {
  assertCan(ctx, "mail.manage");
  const steps: MailTestStep[] = [];
  const finish = async () => {
    const ok = steps.every((s) => s.ok !== false);
    await audit(prisma, ctx, { action: "mail.test", entityType: "mailbox", entityId: mailConfig()?.mailbox ?? "-", metadata: { ok, failedStep: steps.find((s) => s.ok === false)?.step ?? null } });
    return { ok, steps };
  };

  const config = mailConfig();
  if (!config) {
    steps.push({ step: "Konfiguration", ok: false, message: "MAIL_MAILBOX ist nicht gesetzt – die E-Mail-Anbindung ist ausgeschaltet." });
    return finish();
  }
  steps.push({ step: "Konfiguration", ok: true, message: `Postfach ${config.mailbox}, Mandant ${config.tenantId}.` });
  const client = graphClient(config);

  let token: string;
  try {
    token = await client.getToken(true);
    steps.push({ step: "Anmeldung", ok: true, message: "Die App-Registrierung hat ein Zugriffstoken für Microsoft Graph erhalten." });
  } catch (err) {
    steps.push({ step: "Anmeldung", ok: false, message: describeMailError(err) });
    return finish();
  }

  try {
    const inbox = await client.getFolder("inbox");
    steps.push({ step: "Postfach", ok: true, message: `Posteingang „${inbox.displayName}“ erreichbar: ${inbox.totalItemCount} Nachrichten, davon ${inbox.unreadItemCount} ungelesen.` });
  } catch (err) {
    steps.push({ step: "Postfach", ok: false, message: describeMailError(err) });
    return finish();
  }

  try {
    await client.probeInboxRead();
    steps.push({ step: "Lesen", ok: true, message: "Nachrichten des Posteingangs können gelesen werden." });
  } catch (err) {
    steps.push({ step: "Lesen", ok: false, message: describeMailError(err) });
  }

  try {
    const { deleted } = await client.probeDraftWrite();
    steps.push({
      step: "Schreiben",
      ok: true,
      message: deleted
        ? "Ein Testentwurf wurde angelegt und wieder gelöscht (Mail.ReadWrite)."
        : "Ein Testentwurf wurde angelegt, ließ sich aber nicht wieder löschen – bitte den Entwurf „ServiceDesk-Verbindungstest“ im Postfach von Hand entfernen.",
    });
  } catch (err) {
    steps.push({ step: "Schreiben", ok: false, message: `Entwürfe können nicht angelegt werden – ohne sie ist kein Versand möglich. ${describeMailError(err)}` });
  }

  const roles = tokenRoles(token);
  if (roles?.includes("Mail.Send")) {
    steps.push({ step: "Senden", ok: true, message: "Das Zugriffstoken enthält die Anwendungsberechtigung Mail.Send. Es wurde keine E-Mail gesendet." });
  } else {
    steps.push({
      step: "Senden",
      ok: null,
      message:
        "Nicht prüfbar, ohne eine E-Mail zu senden: Das Zugriffstoken enthält die Anwendungsberechtigung Mail.Send nicht. " +
        "Ist die Berechtigung in Exchange Online direkt für dieses Postfach vergeben (RBAC für Anwendungen), ist das normal – senden Sie dann zur Kontrolle eine Antwort aus einem Testticket. " +
        "Andernfalls fehlt die Berechtigung Mail.Send.",
    });
  }
  return finish();
}
