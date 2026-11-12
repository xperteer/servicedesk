import type { Mailbox, Prisma } from "@/generated/prisma/client";
import { workerCtx, type Ctx } from "@/lib/context";
import { inTransaction, prisma, withAdvisoryLock } from "@/lib/db";
import { ConflictError, MailDisabledError, NotFoundError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { readAttachmentData } from "@/modules/attachments/service";
import { audit } from "@/modules/audit/audit";
import { assertCan, assertOrgAccess, orgScopeWhere } from "@/modules/auth/permissions";
import { emit } from "@/modules/events/outbox";
import { surveyMailBodyForSend } from "@/modules/survey/service";
import { notify } from "@/modules/notifications/service";
import { assertNotInTrash } from "@/modules/tickets/trash";
import { parseStoredRecipients } from "./addresses";
import { threadMessagesWhere, wrapMailDocument } from "./compose";
import { SIGNATURE_LOGO_CID, signatureLogo, styleMailSignatures } from "./signature-style";
import { AUTO_RESPONSE_SUPPRESS_HEADER, describeMailError, GraphError, isGraphNotFound, type GraphDraftContent, type GraphMailClient, type GraphMessageState } from "./graph";
import { normalizeMessageId } from "./headers";
import { ensureMailbox, graphClient, MAIL_PAUSED_MESSAGE, mailConfig, requireMailConfig } from "./mailbox";

/**
 * E-Mail-Versand öffentlicher Antworten (und Weiterleitungen an Dritte) als wiederaufsetzbare Zustandsmaschine:
 *
 *   QUEUED ──Entwurf anlegen──► SENDING ──Inhalt und Anhänge setzen──► Senden anfordern ──► SENT ──► Nachbereitung
 *
 * Jeder Schritt hält seinen Fortschritt in der Datenbank fest, bevor der nächste beginnt. Nach einem Absturz
 * entscheidet der Zustand der Nachricht im Postfach (unveränderliche Kennung des Entwurfs), wie es weitergeht:
 *  - Die Nachricht ist kein Entwurf mehr → sie wurde gesendet; es fehlt nur die Nachbereitung.
 *  - Der Entwurf existiert noch → derselbe Entwurf wird weiterverwendet (ein Entwurf kann nur einmal gesendet werden).
 *  - Die Nachricht ist nicht auffindbar → ohne Sendeanforderung wird ein neuer Entwurf angelegt; nach einer
 *    Sendeanforderung wird gewartet und im Zweifel NICHT erneut gesendet (lieber ein klarer Fehler als ein Duplikat).
 */

type Tx = Prisma.TransactionClient;

/** Wartezeiten vor dem 2., 3., 4. und 5. Versuch. */
const SEND_RETRY_MINUTES = [1, 5, 15, 60];
export const OUTBOUND_MAX_ATTEMPTS = SEND_RETRY_MINUTES.length + 1;
/** Solange nach einer Sendeanforderung wird ein noch vorhandener Entwurf nicht erneut angefasst (er kann im Postausgang liegen). */
const SEND_GRACE_MS = 2 * 60_000;
/** Solange wird nach einer Sendeanforderung auf das Erscheinen der gesendeten Nachricht gewartet. */
const SEND_UNCLEAR_MS = 15 * 60_000;
/** Solange wird versucht, Message-ID und Unterhaltung einer gesendeten Nachricht nachzutragen. */
const FINALIZE_WINDOW_MS = 24 * 3_600_000;
const FINALIZE_POLL_DELAYS_MS = [0, 1500, 4000];
const BATCH_SIZE = 20;

export type MailSendCounts = { sent: number; failed: number; retrying: number; waiting: number; finalized: number };
export type MailSendResult = { state: "disabled" | "locked" | "inactive" | "ok"; counts: MailSendCounts };

const emptyCounts = (): MailSendCounts => ({ sent: 0, failed: 0, retrying: 0, waiting: 0, finalized: 0 });

let sleepImpl: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Nur für Tests: Wartezeiten der Nachbereitung ersetzen. */
export function setOutboundSleep(fn: ((ms: number) => Promise<void>) | undefined): void {
  sleepImpl = fn ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
}

/** Fehler der Zustandsmaschine mit eigener Aussage, ob ein weiterer Versuch sinnvoll ist. */
class SendFailure extends Error {
  constructor(
    message: string,
    public readonly permanent: boolean,
  ) {
    super(message);
    this.name = "SendFailure";
  }
}

const outboundInclude = {
  comment: { select: { id: true, visibility: true, authorType: true, forward: true, authorUserId: true, ruleId: true, ruleName: true, attachments: { select: { id: true, fileName: true, mimeType: true, sizeBytes: true, storageKey: true }, orderBy: { createdAt: "asc" as const } } } },
  ticket: { select: { id: true, number: true, organizationId: true, assigneeId: true } },
} satisfies Prisma.MailMessageInclude;
type OutboundMessage = Prisma.MailMessageGetPayload<{ include: typeof outboundInclude }>;

// ───────────────────────────── Nachbereitung ─────────────────────────────

/** Hält den Versand fest: Message-ID und Unterhaltung der gesendeten Nachricht für die Zuordnung späterer Antworten. */
async function markSent(messageId: string, state: GraphMessageState, now: Date): Promise<void> {
  const internetMessageId = normalizeMessageId(state.internetMessageId);
  const data = {
    status: "SENT" as const,
    statusReason: null,
    lastError: null,
    nextAttemptAt: null,
    sentAt: state.sentDateTime ? new Date(state.sentDateTime) : now,
    conversationId: state.conversationId,
    graphId: state.id,
  };
  try {
    await prisma.mailMessage.update({ where: { id: messageId }, data: { ...data, internetMessageId } });
  } catch (err) {
    if ((err as { code?: string } | null)?.code !== "P2002" || !internetMessageId) throw err;
    // Die Message-ID ist bereits vergeben – etwa weil die eigene Kopie (Postfach in CC) vor der Nachbereitung als
    // Eingang gespeichert wurde. Die Kennung gehört zur gesendeten Nachricht: einer aussortierten Kopie ohne Ticket wird sie entzogen.
    await inTransaction(prisma, async (tx) => {
      const own = await tx.mailMessage.findUniqueOrThrow({ where: { id: messageId }, select: { mailboxId: true } });
      const released = await tx.mailMessage.updateMany({ where: { mailboxId: own.mailboxId, internetMessageId, direction: "INBOUND", status: "IGNORED", ticketId: null }, data: { internetMessageId: null } });
      await tx.mailMessage.update({ where: { id: messageId }, data: { ...data, ...(released.count > 0 ? { internetMessageId } : {}) } });
      if (released.count === 0) logger.error({ mailMessageId: messageId }, "Message-ID der gesendeten E-Mail ist bereits einer anderen Nachricht zugeordnet");
    });
  }
}

/**
 * Trägt nach dem Senden Message-ID, Unterhaltung und Sendezeit nach. Die gesendete Nachricht ist unter der
 * Kennung des Entwurfs abrufbar, laut Microsoft aber nicht unbedingt sofort – deshalb mit kurzen Wiederholungen
 * und, falls nötig, in späteren Läufen.
 */
async function finalizeSent(client: GraphMailClient, message: { id: string; graphId: string; sentAt: Date | null }, now: Date, delays: readonly number[]): Promise<boolean> {
  for (const delay of delays) {
    if (delay > 0) await sleepImpl(delay);
    const state = await client.getMessageState(message.graphId);
    if (state && !state.isDraft && state.internetMessageId) {
      await markSent(message.id, state, now);
      return true;
    }
  }
  const expired = now.getTime() - (message.sentAt?.getTime() ?? now.getTime()) > FINALIZE_WINDOW_MS;
  await prisma.mailMessage.update({ where: { id: message.id }, data: { nextAttemptAt: expired ? null : new Date(now.getTime() + 60_000) } });
  return false;
}

// ───────────────────────────── Zustandsmaschine ─────────────────────────────

/**
 * Entwurf anlegen: als Antwort auf die jüngste Nachricht des E-Mail-Verlaufs (Exchange setzt In-Reply-To und
 * References und hält die Unterhaltung zusammen), sonst als neue Nachricht. Ist die jüngste Nachricht im
 * Postfach nicht mehr vorhanden, wird die nächstältere verwendet. Von Mitarbeitern weitergeleitete E-Mails zählen
 * nicht (siehe `forwarded.ts`).
 */
async function createDraftForThread(client: GraphMailClient, message: OutboundMessage, content: GraphDraftContent): Promise<{ id: string; reply: boolean }> {
  // Weiterleitungen beginnen einen eigenen Verlauf mit dem Dritten – nie als Antwort auf eine E-Mail des Kunden.
  if (message.isForward) return { id: (await client.createDraft(content, message.id, extraHeadersFor(message))).id, reply: false };
  const anchors = await prisma.mailMessage.findMany({
    where: {
      AND: [threadMessagesWhere(message.ticketId!), { OR: [{ direction: "INBOUND" }, { direction: "OUTBOUND", sentAt: { not: null }, status: { in: ["SENT", "FAILED"] } }] }],
      id: { not: message.id },
      mailboxId: message.mailboxId,
      graphId: { not: null },
      // Eine von einem Mitarbeiter weitergeleitete E-Mail gehört zu seinem Verlauf, nicht zu dem des Kunden: Eine Antwort
      // darauf ginge (vor dem Setzen der Empfänger) an den Mitarbeiter und trüge dessen Unterhaltung weiter.
      staffForward: false,
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 3,
    select: { graphId: true },
  });
  for (const anchor of anchors) {
    try {
      return { id: (await client.createReplyDraft(anchor.graphId!)).id, reply: true };
    } catch (err) {
      if (!isGraphNotFound(err)) throw err;
    }
  }
  return { id: (await client.createDraft(content, message.id, extraHeadersFor(message))).id, reply: false };
}

/**
 * Zusätzliche Kopfzeilen: Eingangsbestätigungen, Zufriedenheitsumfragen, Lösungsmeldungen (Nachrichten des Systems) und
 * Erinnerungen einer Regel bitten den Empfänger, nicht automatisch zu antworten.
 */
function extraHeadersFor(message: { isAcknowledgement: boolean; isSurvey?: boolean; comment?: { ruleName: string | null; authorType?: string } | null }) {
  return message.isAcknowledgement || message.isSurvey || message.comment?.ruleName || message.comment?.authorType === "SYSTEM" ? [AUTO_RESPONSE_SUPPRESS_HEADER] : [];
}

async function postpone(messageId: string, until: Date): Promise<void> {
  await prisma.mailMessage.update({ where: { id: messageId }, data: { nextAttemptAt: until } });
}

/** Fortschritt eines Versuchs, den auch die Fehlerbehandlung kennen muss. */
type DeliveryProgress = { sendRequested: boolean };

async function runDelivery(client: GraphMailClient, message: OutboundMessage, now: Date, counts: MailSendCounts, progress: DeliveryProgress): Promise<void> {
  let graphId = message.graphId;
  let sendRequestedAt = message.sendRequestedAt;

  if (graphId) {
    // Wiederaufnahme: Zuerst klären, was aus dem bekannten Entwurf geworden ist.
    const state = await client.getMessageState(graphId);
    if (state && !state.isDraft) {
      // Bereits gesendet (z. B. Absturz zwischen Senden und Speichern): nur noch festhalten – nie ein zweites Mal senden.
      await markSent(message.id, state, now);
      counts.sent++;
      return;
    }
    if (!state) {
      if (sendRequestedAt) {
        if (now.getTime() - sendRequestedAt.getTime() < SEND_UNCLEAR_MS) {
          await postpone(message.id, new Date(now.getTime() + 30_000));
          counts.waiting++;
          return;
        }
        throw new SendFailure(
          "Der Versand wurde angefordert, die Nachricht ist im Postfach aber nicht auffindbar. Ob sie zugestellt wurde, ist unklar – bitte im Ordner „Gesendete Elemente“ des Postfachs prüfen und nur bei Bedarf erneut senden.",
          true,
        );
      }
      // Der Entwurf wurde gelöscht, bevor je ein Versand angefordert war: von vorn beginnen.
      graphId = null;
    } else if (sendRequestedAt && now.getTime() - sendRequestedAt.getTime() < SEND_GRACE_MS) {
      await postpone(message.id, new Date(sendRequestedAt.getTime() + SEND_GRACE_MS));
      counts.waiting++;
      return;
    }
  }

  // Zufriedenheitsumfrage: Das Token der Bewertungslinks entsteht erst hier – gespeichert ist nur ein Platzhalter.
  const bodyHtml = message.isSurvey ? await surveyMailBodyForSend(message) : message.bodyHtml;
  // Signatur gestalten (Schrift, Farben, Logo) – gespeichert bleibt der schlichte Text.
  const logo = await signatureLogo();
  const styled = styleMailSignatures(bodyHtml, { logoAvailable: logo !== null });
  const content: GraphDraftContent = {
    subject: message.subject,
    bodyHtml: wrapMailDocument(styled.html),
    to: parseStoredRecipients(message.toRecipients),
    cc: parseStoredRecipients(message.ccRecipients),
  };
  if (content.to.length === 0) throw new SendFailure("Die E-Mail hat keinen gültigen Empfänger.", true);

  let replyDraftCreated = false;
  if (!graphId) {
    const draft = await createDraftForThread(client, message, content);
    graphId = draft.id;
    replyDraftCreated = draft.reply;
    // Sofort festhalten: Ab jetzt findet jede Wiederaufnahme diesen Entwurf. Nur wenn die Nachricht noch in dem
    // Zustand ist, den dieser Lauf gelesen hat – hat inzwischen ein anderer Prozess übernommen (z. B. nach dem
    // Verlust der Datenbanksperre), wird der eben angelegte Entwurf verworfen statt ein zweites Mal gesendet.
    const stored = await prisma.mailMessage.updateMany({
      where: { id: message.id, graphId: message.graphId, sendRequestedAt: message.sendRequestedAt, status: { in: ["QUEUED", "SENDING"] } },
      data: { graphId, status: "SENDING", sendRequestedAt: null },
    });
    if (stored.count === 0) {
      logger.warn({ mailMessageId: message.id }, "E-Mail wird bereits von einem anderen Lauf gesendet; der zusätzliche Entwurf wird verworfen");
      await client.deleteMessage(graphId).catch((err: unknown) => logger.warn({ err: describeMailError(err), mailMessageId: message.id }, "Überzähliger Entwurf konnte nicht gelöscht werden"));
      return;
    }
    sendRequestedAt = null;
  }

  // Empfänger, Betreff und Text ausdrücklich setzen – genau der gespeicherte Stand, kein zitierter Verlauf,
  // keine von Exchange vorgeschlagenen Empfänger.
  await client.updateDraft(graphId, content);
  if (replyDraftCreated) {
    // Die Kennzeichnung ist rein informativ; scheitert sie, wird trotzdem gesendet.
    await client.tagDraft(graphId, message.id, extraHeadersFor(message)).catch((err: unknown) => logger.warn({ err: describeMailError(err), mailMessageId: message.id }, "Antwortentwurf konnte nicht gekennzeichnet werden"));
  }

  // Anhänge: Vorhandene zuerst entfernen (Antwortentwürfe übernehmen eingebettete Bilder der Vorlage; nach einem
  // Abbruch können bereits eigene Anhänge am Entwurf hängen), dann genau die Anhänge der Antwort anfügen.
  for (const existing of await client.listAttachments(graphId)) await client.deleteAttachment(graphId, existing.id);
  for (const attachment of await attachmentsToSend(message)) {
    await client.addAttachment(graphId, { name: attachment.fileName, contentType: attachment.mimeType, data: await readAttachmentData(attachment.storageKey) });
  }
  if (styled.usesLogo && logo) await client.addAttachment(graphId, { name: "xperteer.png", contentType: "image/png", data: logo, contentId: SIGNATURE_LOGO_CID });

  // Sendeanforderung vor dem Aufruf festhalten – und nur weitermachen, wenn genau dieser Prozess sie gesetzt hat.
  const claimed = await prisma.mailMessage.updateMany({
    where: { id: message.id, graphId, sendRequestedAt, status: { in: ["QUEUED", "SENDING"] } },
    data: { status: "SENDING", sendRequestedAt: now },
  });
  if (claimed.count === 0) return;
  progress.sendRequested = true;
  await client.sendDraft(graphId);
  await prisma.mailMessage.update({ where: { id: message.id }, data: { status: "SENT", sentAt: now, statusReason: null, lastError: null, nextAttemptAt: now } });
  counts.sent++;
  try {
    if (await finalizeSent(client, { id: message.id, graphId, sentAt: now }, now, FINALIZE_POLL_DELAYS_MS)) counts.finalized++;
  } catch (err) {
    // Gesendet ist gesendet: Ein Fehler der Nachbereitung darf den Versand nie als fehlgeschlagen erscheinen lassen
    // (sonst würde erneut gesendet). Die Angaben werden in einem späteren Lauf nachgetragen.
    logger.warn({ err: describeMailError(err), mailMessageId: message.id }, "Angaben der gesendeten E-Mail konnten noch nicht nachgetragen werden");
  }
}

/**
 * Anhänge der E-Mail: bei Antworten die der Antwort, bei Weiterleitungen die gewählten Anhänge des Tickets – erneut auf
 * das Ticket geprüft (ein inzwischen fehlender Anhang wird übergangen statt eine fremde Datei zu senden).
 */
async function attachmentsToSend(message: OutboundMessage) {
  if (!message.isForward) return message.comment!.attachments;
  if (message.forwardAttachmentIds.length === 0) return [];
  const rows = await prisma.attachment.findMany({ where: { id: { in: message.forwardAttachmentIds }, ticketId: message.ticketId! }, select: { id: true, fileName: true, mimeType: true, sizeBytes: true, storageKey: true } });
  return message.forwardAttachmentIds.flatMap((id) => rows.filter((r) => r.id === id));
}

async function notifyFailure(db: Tx, message: OutboundMessage, reason: string, now: Date): Promise<void> {
  // Verfasser der Antwort; gibt es ihn nicht mehr, der Bearbeiter des Tickets.
  const userId = message.comment?.authorUserId ?? message.ticket?.assigneeId;
  if (!userId || !message.ticket) return;
  await notify(db, { userId, type: "MAIL_DELIVERY_FAILED", title: "E-Mail konnte nicht gesendet werden", body: reason, ticketId: message.ticket.id, dedupeKey: `mail-send-failed:${message.id}:${now.toISOString()}` });
}

async function failPermanently(message: OutboundMessage, reason: string, attempts: number, now: Date, ctx: Ctx): Promise<void> {
  const statusReason = `Versand fehlgeschlagen: ${reason}`.slice(0, 500);
  await inTransaction(prisma, async (tx) => {
    await tx.mailMessage.update({ where: { id: message.id }, data: { status: "FAILED", statusReason, lastError: reason.slice(0, 1000), attempts, nextAttemptAt: null } });
    await notifyFailure(tx, message, statusReason, now);
    if (message.ticket) {
      await audit(tx, ctx, { action: "mail.delivery_failed", entityType: "mail_message", entityId: message.id, organizationId: message.ticket.organizationId, ticketId: message.ticket.id, metadata: { subject: message.subject, reason: statusReason, attempts } });
    }
  });
}

async function handleSendError(message: OutboundMessage, err: unknown, now: Date, counts: MailSendCounts, progress: DeliveryProgress): Promise<void> {
  const reason = describeMailError(err);
  const attempts = message.attempts + 1;
  // Dauerhaft: Graph lehnt die Nachricht oder den Zugriff ab (ungültiger Empfänger, fehlende Berechtigung, zu groß).
  const permanent = err instanceof SendFailure ? err.permanent : err instanceof GraphError && (err.kind === "rejected" || err.kind === "forbidden" || err.kind === "too_large");
  logger.warn({ err: reason, mailMessageId: message.id, attempts, permanent }, "E-Mail-Versand fehlgeschlagen");
  if (permanent || attempts >= OUTBOUND_MAX_ATTEMPTS) {
    await failPermanently(message, permanent ? reason : `${reason} (nach ${attempts} Versuchen aufgegeben)`, attempts, now, workerCtx());
    counts.failed++;
    return;
  }
  const backoffMs = (SEND_RETRY_MINUTES[attempts - 1] ?? 60) * 60_000;
  const retryAfterMs = err instanceof GraphError ? (err.details.retryAfterMs ?? 0) : 0;
  // Entwurf verschwunden, bevor je ein Versand angefordert war: beim nächsten Versuch neu anlegen. War der Versand
  // schon angefordert – in einem früheren Versuch oder in diesem (dann meldet Graph „nicht gefunden“ erst auf die
  // Sendeanforderung selbst) –, bleibt der Stand unverändert: Der nächste Lauf entscheidet anhand der Nachricht im
  // Postfach und sendet im Zweifel nicht erneut.
  const draftGone = isGraphNotFound(err) && message.sendRequestedAt === null && !progress.sendRequested;
  await prisma.mailMessage.update({
    where: { id: message.id },
    data: {
      attempts,
      lastError: reason.slice(0, 1000),
      statusReason: `Versuch ${attempts} von ${OUTBOUND_MAX_ATTEMPTS} fehlgeschlagen: ${reason}`.slice(0, 500),
      nextAttemptAt: new Date(now.getTime() + Math.max(backoffMs, retryAfterMs)),
      ...(draftGone ? { graphId: null, sendRequestedAt: null, status: "QUEUED" as const } : {}),
    },
  });
  counts.retrying++;
}

async function deliver(client: GraphMailClient, messageId: string, now: Date, counts: MailSendCounts): Promise<void> {
  const message = await prisma.mailMessage.findUnique({ where: { id: messageId }, include: outboundInclude });
  if (!message || message.direction !== "OUTBOUND" || (message.status !== "QUEUED" && message.status !== "SENDING")) return;
  const progress: DeliveryProgress = { sendRequested: false };
  try {
    // Dritte Sicherung nach Service und Datenbank-Trigger: Nur öffentliche Antworten verlassen das System – und
    // Weiterleitungen, die als solche angelegt wurden (eine gewöhnliche interne Notiz nie).
    const allowed = message.isForward ? message.comment?.forward === "FORWARD" && message.comment.visibility === "INTERNAL" : message.comment?.visibility === "PUBLIC";
    if (!message.comment || !allowed || !message.ticketId) {
      throw new SendFailure(message.isForward ? "Versand verweigert: Die Nachricht ist keine Weiterleitung eines Tickets." : "Versand verweigert: Die Nachricht ist keine öffentliche Antwort eines Tickets.", true);
    }
    await runDelivery(client, message, now, counts, progress);
  } catch (err) {
    await handleSendError(message, err, now, counts, progress);
  }
}

/** Vorgemerkte E-Mails eines früheren, nicht mehr konfigurierten Postfachs können nicht gesendet werden. */
async function failForeignMailboxMessages(mailbox: Mailbox, now: Date, counts: MailSendCounts): Promise<void> {
  const stranded = await prisma.mailMessage.findMany({ where: { direction: "OUTBOUND", status: { in: ["QUEUED", "SENDING"] }, mailboxId: { not: mailbox.id } }, include: outboundInclude, take: BATCH_SIZE });
  for (const message of stranded) {
    await failPermanently(message, `Das Postfach, über das diese E-Mail gesendet werden sollte, ist nicht mehr angebunden (aktuell: ${mailbox.address}).`, message.attempts, now, workerCtx());
    counts.failed++;
  }
}

/**
 * Hintergrundjob `mail.send`: sendet vorgemerkte E-Mails, wiederholt fehlgeschlagene Versuche nach Wartezeit und
 * trägt Angaben gesendeter Nachrichten nach. Mit `onlyMessageId` wird nur diese eine Nachricht bearbeitet
 * (Auslöser: Outbox-Ereignis direkt nach dem Speichern der Antwort).
 */
export async function sendQueuedMail(options: { now?: Date; onlyMessageId?: string } = {}): Promise<MailSendResult> {
  const config = mailConfig();
  if (!config) return { state: "disabled", counts: emptyCounts() };
  const now = options.now ?? new Date();
  const locked = await withAdvisoryLock("mail.send", async () => {
    const counts = emptyCounts();
    const mailbox = await ensureMailbox(prisma, now);
    // Pausiert: Vorgemerkte E-Mails bleiben liegen und werden gesendet, sobald die Anbindung wieder eingeschaltet ist.
    if (!mailbox.isActive) return null;
    const client = graphClient(config);
    if (!options.onlyMessageId) await failForeignMailboxMessages(mailbox, now, counts);

    const due = await prisma.mailMessage.findMany({
      where: { mailboxId: mailbox.id, direction: "OUTBOUND", status: { in: ["QUEUED", "SENDING"] }, nextAttemptAt: { lte: now }, ...(options.onlyMessageId ? { id: options.onlyMessageId } : {}) },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: BATCH_SIZE,
      select: { id: true },
    });
    for (const { id } of due) await deliver(client, id, now, counts);

    if (!options.onlyMessageId) {
      const unfinished = await prisma.mailMessage.findMany({
        where: { mailboxId: mailbox.id, direction: "OUTBOUND", status: "SENT", internetMessageId: null, graphId: { not: null }, nextAttemptAt: { lte: now } },
        orderBy: [{ sentAt: "asc" }, { id: "asc" }],
        take: BATCH_SIZE,
        select: { id: true, graphId: true, sentAt: true },
      });
      for (const message of unfinished) {
        try {
          if (await finalizeSent(client, { id: message.id, graphId: message.graphId!, sentAt: message.sentAt }, now, [0])) counts.finalized++;
        } catch (err) {
          // Gesendet ist gesendet: Die Nachbereitung wird im nächsten Lauf erneut versucht.
          logger.warn({ err: describeMailError(err), mailMessageId: message.id }, "Angaben der gesendeten E-Mail konnten noch nicht nachgetragen werden");
        }
      }
    }
    return counts;
  });
  if (!locked.acquired) return { state: "locked", counts: emptyCounts() };
  return locked.result ? { state: "ok", counts: locked.result } : { state: "inactive", counts: emptyCounts() };
}

/** Outbox-Handler: Zu einer eben gespeicherten öffentlichen Antwort die vorgemerkte E-Mail sofort senden. */
export async function sendMailForComment(commentId: string): Promise<void> {
  if (!mailConfig()) return;
  const queued = await prisma.mailMessage.findFirst({ where: { commentId, direction: "OUTBOUND", status: "QUEUED" }, select: { id: true } });
  // Ist die Sperre gerade vergeben, übernimmt der minütliche Lauf.
  if (queued) await sendQueuedMail({ onlyMessageId: queued.id });
}

// ───────────────────────────── Übersicht ─────────────────────────────

/** Ausgehende E-Mails eines Status (Standard: fehlgeschlagene) im Kundenumfang des Benutzers, neueste zuerst. */
export async function listOutboundMessages(ctx: Ctx, query: { status: "FAILED" | "QUEUED" | "SENDING" | "SENT"; cursor?: string; limit: number }) {
  assertCan(ctx, "ticket.read");
  const rows = await prisma.mailMessage.findMany({
    where: { direction: "OUTBOUND", status: query.status, ...orgScopeWhere(ctx), ticket: { is: { deletedAt: null } } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: query.limit + 1,
    ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    select: {
      id: true,
      status: true,
      statusReason: true,
      subject: true,
      toRecipients: true,
      ccRecipients: true,
      attempts: true,
      lastError: true,
      nextAttemptAt: true,
      sentAt: true,
      createdAt: true,
      commentId: true,
      isAcknowledgement: true,
      isSurvey: true,
      isForward: true,
      ticket: { select: { id: true, number: true, subject: true, status: true, organization: { select: { id: true, name: true } } } },
    },
  });
  const page = rows.slice(0, query.limit);
  return {
    items: page.map((m) => ({
      id: m.id,
      status: m.status,
      statusReason: m.statusReason,
      subject: m.subject,
      to: parseStoredRecipients(m.toRecipients),
      cc: parseStoredRecipients(m.ccRecipients),
      attempts: m.attempts,
      lastError: m.lastError,
      nextAttemptAt: m.nextAttemptAt,
      sentAt: m.sentAt,
      createdAt: m.createdAt,
      commentId: m.commentId,
      /** Automatische Eingangsbestätigung statt Antwort eines Mitarbeiters. */
      acknowledgement: m.isAcknowledgement,
      /** Zufriedenheitsumfrage nach dem Lösen. */
      survey: m.isSurvey,
      /** Weiterleitung an Dritte statt Antwort an den Kunden. */
      forward: m.isForward,
      ticket: m.ticket,
    })),
    nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
  };
}
export type OutboundList = Awaited<ReturnType<typeof listOutboundMessages>>;

// ───────────────────────────── Erneut senden ─────────────────────────────

/**
 * Stellt eine fehlgeschlagene E-Mail erneut in den Versand – mit unveränderten Empfängern und unverändertem Inhalt.
 * Erlaubt für Benutzer mit Schreibzugriff auf das Ticket.
 */
export async function retryOutboundMail(ctx: Ctx, messageId: string, now = new Date()) {
  assertCan(ctx, "ticket.write");
  requireMailConfig();
  return inTransaction(prisma, async (tx) => {
    const message = await tx.mailMessage.findUnique({
      where: { id: messageId },
      select: { id: true, direction: true, status: true, subject: true, organizationId: true, ticketId: true, sentAt: true, sendRequestedAt: true, toRecipients: true, mailbox: { select: { isActive: true } }, ticket: { select: { number: true, deletedAt: true } } },
    });
    if (!message || message.direction !== "OUTBOUND" || !message.ticketId || !message.organizationId) throw new NotFoundError("E-Mail");
    assertOrgAccess(ctx, message.organizationId, "E-Mail");
    if (message.ticket) assertNotInTrash(message.ticket);
    if (message.status !== "FAILED") throw new ConflictError("Nur fehlgeschlagene E-Mails können erneut gesendet werden.");
    if (!message.mailbox.isActive) throw new MailDisabledError(MAIL_PAUSED_MESSAGE);
    // Wurde die E-Mail bereits gesendet (und z. B. als unzustellbar gemeldet), entsteht ein neuer Entwurf; Message-ID
    // und Unterhaltung des früheren Versands gelten für die neue E-Mail nicht mehr und werden nach dem Senden neu
    // nachgetragen. Andernfalls bleibt der bekannte Entwurf maßgeblich: Der Versand prüft ihn zuerst – existiert er
    // noch, wird er weiterverwendet; wurde er doch gesendet (unklarer Ausgang), wird das nur festgehalten statt ein
    // zweites Mal zu senden; ist er verschwunden, entsteht ein neuer.
    const freshDraft = message.sentAt !== null;
    const updated = await tx.mailMessage.updateMany({
      where: { id: message.id, status: "FAILED" },
      data: {
        status: "QUEUED",
        statusReason: null,
        lastError: null,
        attempts: 0,
        nextAttemptAt: now,
        sendRequestedAt: null,
        ...(freshDraft ? { graphId: null, sentAt: null, internetMessageId: null, conversationId: null } : {}),
      },
    });
    if (updated.count === 0) throw new ConflictError("Die E-Mail wurde inzwischen bereits erneut in den Versand gestellt.");
    await audit(tx, ctx, {
      action: "mail.retry",
      entityType: "mail_message",
      entityId: message.id,
      organizationId: message.organizationId,
      ticketId: message.ticketId,
      metadata: { subject: message.subject, recipients: parseStoredRecipients(message.toRecipients).map((r) => r.address).join(", ") },
    });
    await emit(tx, { type: "mail.queued", ticketId: message.ticketId, organizationId: message.organizationId, mailMessageId: message.id });
    return { id: message.id, status: "QUEUED" as const };
  });
}
