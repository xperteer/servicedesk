import { E2E } from "./config";

/**
 * Steuerung des Hilfsprozesses (`mail-stack.ts`) aus den Tests: E-Mails zustellen, Jobs des Workers sofort
 * ausführen lassen, Fehler des Graph-Nachbaus einspeisen.
 */

async function control<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${E2E.controlURL}${path}`, { method, headers: body === undefined ? undefined : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(`Steuerung ${method} ${path}: ${json.error ?? res.status}`);
  return json;
}

export type DeliverMail = {
  from: string | { address: string; name?: string };
  to?: string[];
  cc?: string[];
  replyTo?: string;
  subject: string;
  html?: string;
  text?: string;
  uniqueHtml?: string;
  headers?: Record<string, string>;
  inReplyTo?: string;
  references?: string[];
  attachments?: { name: string; contentType?: string; data: Buffer; isInline?: boolean; contentId?: string }[];
};

export type SentMail = { id: string; to: string[]; cc: string[]; subject: string; bodyHtml: string; attachments: { name: string; size: number; contentType: string }[]; internetMessageId: string };

type JobName = "outbox.dispatch" | "mail.sync" | "mail.send" | "notifications.deliver" | "replies.scheduled";

export type DirectMail = { to: string[]; subject: string; bodyHtml: string; saveToSentItems: boolean };

export const mail = {
  address: E2E.mailbox,

  /** Startet den Worker (nach dem Zurücksetzen der Datenbank). */
  startWorker: () => control<{ ok: true }>("POST", "/worker/start"),

  /** Führt einen Job des Workers sofort aus und wartet auf sein Ergebnis. */
  runJob: async (name: JobName) => (await control<{ result: Record<string, number> }>("POST", `/jobs/${name}`)).result,

  /** Stellt eine E-Mail in den Posteingang des Support-Postfachs zu – ohne sie abzurufen. */
  deliverOnly: (input: DeliverMail) =>
    control<{ id: string; internetMessageId: string }>("POST", "/deliver", { ...input, attachments: input.attachments?.map(({ data, ...rest }) => ({ ...rest, base64: data.toString("base64") })) }),

  /** Stellt eine E-Mail zu und lässt den Worker das Postfach sofort abrufen (Job `mail.sync`). */
  async deliver(input: DeliverMail) {
    const delivered = await mail.deliverOnly(input);
    const counts = await mail.runJob("mail.sync");
    return { ...delivered, counts };
  },

  /** Benachrichtigungen an Mitarbeiter, die über `sendMail` gesendet wurden. */
  directMails: () => control<DirectMail[]>("GET", "/direct-mails"),

  /** Lässt vorgemerkte E-Mails sofort senden, statt auf den Zeitplan der Outbox zu warten. */
  async flushOutbound() {
    await mail.runJob("outbox.dispatch");
    return mail.runJob("mail.send");
  },

  /** Die nächste(n) passende(n) Anfrage(n) an den Graph-Nachbau scheitern lassen. `path` ist ein regulärer Ausdruck. */
  failNext: (rule: { method?: string; path: string; status: number; code?: string; times?: number }) => control<{ ok: true }>("POST", "/fail", rule),

  /** Die nächste passende Anfrage um `ms` verzögern (z. B. um den Zustand „wird gesendet“ sichtbar zu machen). */
  delayNext: (rule: { method?: string; path: string; ms: number }) => control<{ ok: true }>("POST", "/delay", rule),

  setState: (state: { forbidden?: boolean; tokenRoles?: string[] }) => control<{ ok: true }>("POST", "/state", state),

  /** Eingespeiste Fehler und Sonderzustände zurücknehmen. */
  clear: () => control<{ ok: true }>("POST", "/clear"),

  /** Entfernt eine E-Mail aus dem Postfach (wie Löschen in Outlook). */
  remove: (id: string) => control<{ ok: true }>("POST", "/remove", { id }),

  /** Alle vom Graph-Nachbau „gesendeten“ E-Mails. */
  sent: () => control<SentMail[]>("GET", "/sent"),
};
