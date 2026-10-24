/**
 * Hilfsprozess der End-to-End-Tests – AUSSCHLIESSLICH für Tests. Er stellt bereit, was die Anwendung im Betrieb
 * von außen bekommt bzw. neben dem Webserver braucht:
 *
 *  1. den Nachbau von Microsoft Graph und der Microsoft-Anmeldung (`tests/support/fake-graph.ts`) auf einem festen Port;
 *  2. den ECHTEN Worker (`src/worker/main.ts`) als eigenen Prozess – Abruf und Versand laufen also wie im Betrieb
 *     über Redis/BullMQ und die Outbox, nicht über Abkürzungen im Test;
 *  3. den Nachbau der Public API von Lexware Office (`tests/support/fake-lexware.ts`) und der KI-Anbieter
 *     (`tests/support/fake-ai.ts`: Anthropic API, Amazon Bedrock, Azure OpenAI);
 *  4. eine kleine Steuerschnittstelle für die Tests: E-Mail in den Posteingang zustellen, einen Job sofort ausführen
 *     lassen (statt auf seinen Zeitplan zu warten), Fehler und Verzögerungen bei Graph einspeisen, Gesendetes ansehen.
 *
 * Start durch Playwright (`webServer`); der Worker wird erst gestartet, wenn das Zurücksetzen der Datenbank
 * abgeschlossen ist (`POST /worker/start` aus `global-setup.ts`). Von Hand, z. B. für Bildschirmfotos:
 *   E2E_MAIL_AUTOSTART_WORKER=1 node --import tsx tests/e2e/support/mail-stack.ts
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Queue, QueueEvents } from "bullmq";
import { QUEUE_NAME, redisConnection } from "../../../src/worker/queue";
import { FakeGraph, type DeliverInput } from "../../support/fake-graph";
import { FakeAi } from "../../support/fake-ai";
import { FakeLexware, type FakeContact } from "../../support/fake-lexware";
import { FakeTeamViewer } from "../../support/fake-teamviewer";
import { appEnv, E2E, mailEnv } from "./config";

const JOB_NAMES = new Set(["outbox.dispatch", "mail.sync", "mail.send", "followups.process", "due-dates.process", "sla.scan", "tickets.auto-close", "housekeeping", "ai.embeddings", "notifications.deliver", "replies.scheduled", "sla.recompute", "monitoring.evaluate", "ai.prepare-drafts", "teamviewer.sync"]);

type DeliverBody = Omit<DeliverInput, "attachments" | "receivedAt"> & {
  receivedAt?: string;
  attachments?: { name: string; contentType?: string; base64: string; isInline?: boolean; contentId?: string; kind?: "file" | "item" | "reference" }[];
};

const fake = new FakeGraph(E2E.mailbox);
const lexware = new FakeLexware();
const teamViewer = new FakeTeamViewer();
const ai = new FakeAi();
const connection = redisConnection(E2E.redisUrl);
const queue = new Queue(QUEUE_NAME, { connection });
const queueEvents = new QueueEvents(QUEUE_NAME, { connection });
let worker: ChildProcess | undefined;
let workerReady: Promise<void> | undefined;
let workerLog = "";

// Ohne Zuhörer würde ein Verbindungsfehler den Prozess beenden; die klare Meldung liefert `startWorker`.
queue.on("error", () => undefined);
queueEvents.on("error", () => undefined);

function startWorker(): Promise<void> {
  workerReady ??= (async () => {
    // Ohne Redis kein Worker: lieber sofort mit klarer Meldung scheitern, als endlos auf die Verbindung zu warten.
    let timer: NodeJS.Timeout | undefined;
    const unreachable = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`Redis für die E2E-Tests ist nicht erreichbar (E2E_REDIS_URL = ${E2E.redisUrl}).`)), 10_000);
    });
    try {
      await Promise.race([queue.waitUntilReady(), unreachable]);
    } finally {
      clearTimeout(timer);
    }
    // Reste eines früheren Laufs (Zeitpläne, wartende Jobs) verwerfen.
    await queue.obliterate({ force: true });
    await new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, ["--import", "tsx", "src/worker/main.ts"], {
        // Wie die Anwendung mit eigenem Host des Portals: Der Worker bildet die Links der Zufriedenheitsumfrage.
        env: { ...process.env, ...appEnv(), ...mailEnv(), APP_URL: E2E.baseURL, PORTAL_HOSTNAME: E2E.portalHostname, LOG_LEVEL: "info", LOG_PRETTY: "false", SD_SERVICE_NAME: "worker" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      worker = child;
      const timer = setTimeout(() => reject(new Error(`Der Worker meldet sich nicht bereit.\n${workerLog.slice(-2000)}`)), 45_000);
      const onData = (chunk: Buffer) => {
        const text = chunk.toString();
        workerLog = (workerLog + text).slice(-20_000);
        if (process.env.E2E_WORKER_LOG) process.stdout.write(text);
        if (text.includes("Worker gestartet")) {
          clearTimeout(timer);
          resolve();
        }
      };
      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);
      child.on("exit", (code) => {
        clearTimeout(timer);
        worker = undefined;
        reject(new Error(`Der Worker wurde beendet (Code ${code}).\n${workerLog.slice(-2000)}`));
      });
    });
  })();
  return workerReady;
}

/** Stellt den Job wie sein Zeitplan in die Queue und wartet, bis der Worker ihn ausgeführt hat. */
async function runJob(name: string): Promise<unknown> {
  if (!JOB_NAMES.has(name)) throw new Error(`Unbekannter Job: ${name}`);
  await startWorker();
  const job = await queue.add(name, {}, { removeOnComplete: 100, removeOnFail: 100 });
  return job.waitUntilFinished(queueEvents, 30_000);
}

async function readJson<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return (text ? JSON.parse(text) : {}) as T;
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body ?? null);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(payload) });
  res.end(payload);
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", E2E.controlURL);
  const route = `${req.method} ${url.pathname}`;

  if (route === "GET /health") return send(res, 200, { ok: true, worker: worker ? "running" : "stopped" });
  if (route === "POST /worker/start") {
    try {
      await startWorker();
    } catch (err) {
      // Ein späterer Aufruf darf es erneut versuchen.
      workerReady = undefined;
      throw err;
    }
    return send(res, 200, { ok: true });
  }
  if (route === "GET /worker/log") return send(res, 200, { log: workerLog });

  if (route === "POST /deliver") {
    const body = await readJson<DeliverBody>(req);
    const message = fake.deliver({
      ...body,
      receivedAt: body.receivedAt ? new Date(body.receivedAt) : undefined,
      attachments: body.attachments?.map((a) => ({ name: a.name, contentType: a.contentType, data: Buffer.from(a.base64, "base64"), isInline: a.isInline, contentId: a.contentId, kind: a.kind })),
    });
    return send(res, 200, { id: message.id, internetMessageId: message.internetMessageId });
  }
  const jobMatch = /^POST \/jobs\/([a-z.-]+)$/.exec(route);
  if (jobMatch) return send(res, 200, { result: await runJob(jobMatch[1]!) });

  if (route === "POST /fail") {
    const body = await readJson<{ method?: string; path: string; status: number; code?: string; times?: number }>(req);
    fake.failNext({ method: body.method, path: new RegExp(body.path), status: body.status, code: body.code, times: body.times });
    return send(res, 200, { ok: true });
  }
  if (route === "POST /delay") {
    const body = await readJson<{ method?: string; path: string; ms: number }>(req);
    fake.onNext({ method: body.method, path: new RegExp(body.path) }, () => new Promise((resolve) => setTimeout(resolve, body.ms)));
    return send(res, 200, { ok: true });
  }
  if (route === "POST /state") {
    const body = await readJson<{ forbidden?: boolean; tokenRoles?: string[] }>(req);
    if (body.forbidden !== undefined) fake.forbidden = body.forbidden;
    if (body.tokenRoles) fake.tokenRoles = body.tokenRoles;
    return send(res, 200, { ok: true });
  }
  if (route === "POST /clear") {
    fake.clearFailures();
    fake.forbidden = false;
    fake.tokenRoles = ["Mail.ReadWrite", "Mail.Send"];
    return send(res, 200, { ok: true });
  }
  if (route === "POST /remove") {
    const body = await readJson<{ id: string }>(req);
    fake.remove(body.id);
    return send(res, 200, { ok: true });
  }
  if (route === "GET /sent") return send(res, 200, fake.sent);
  // Benachrichtigungen an Mitarbeiter (sendMail, ohne Entwurf).
  if (route === "GET /direct-mails") return send(res, 200, fake.directMails);

  if (route === "POST /lexware/contacts") {
    const body = await readJson<{ contacts: FakeContact[] }>(req);
    lexware.contacts = body.contacts;
    return send(res, 200, { ok: true });
  }
  if (route === "POST /lexware/reset") {
    lexware.reset();
    return send(res, 200, { ok: true });
  }
  if (route === "GET /lexware/state") return send(res, 200, { apiKey: lexware.apiKey, requests: lexware.requests });

  if (route === "POST /teamviewer/reset") {
    teamViewer.reset();
    return send(res, 200, { ok: true });
  }
  if (route === "GET /teamviewer/state") return send(res, 200, { token: teamViewer.token, sessions: teamViewer.sessions, requests: teamViewer.requests });

  if (route === "GET /ai/state") {
    return send(res, 200, {
      origin: ai.origin,
      keys: { anthropicApiKey: ai.anthropicApiKey, awsAccessKeyId: ai.awsAccessKeyId, awsSecretAccessKey: ai.awsSecretAccessKey, azureApiKey: ai.azureApiKey },
      requests: ai.requests.map((r) => ({ kind: r.kind, path: r.path, body: JSON.stringify(r.body) })),
    });
  }
  if (route === "POST /ai/reset") {
    ai.reset();
    return send(res, 200, { ok: true });
  }
  if (route === "POST /ai/delay") {
    ai.delayMs = (await readJson<{ ms: number }>(req)).ms;
    return send(res, 200, { ok: true });
  }
  return send(res, 404, { error: `Unbekannte Route ${route}` });
}

async function main(): Promise<void> {
  await fake.start(E2E.graphPort);
  await lexware.start(E2E.lexwarePort);
  await teamViewer.start(E2E.teamViewerPort);
  await ai.start(E2E.aiPort);
  const control = createServer((req, res) => {
    handle(req, res).catch((err: unknown) => send(res, 500, { error: err instanceof Error ? err.message : String(err) }));
  });
  await new Promise<void>((resolve, reject) => {
    control.once("error", reject);
    control.listen(E2E.controlPort, "127.0.0.1", resolve);
  });
  if (process.env.E2E_MAIL_AUTOSTART_WORKER) await startWorker();
  console.log(`E2E-Hilfsprozess bereit: Graph-Nachbau ${fake.origin}, Steuerung ${E2E.controlURL}`);

  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    worker?.removeAllListeners("exit");
    worker?.kill("SIGTERM");
    control.close();
    await fake.stop().catch(() => undefined);
    await lexware.stop().catch(() => undefined);
    await teamViewer.stop().catch(() => undefined);
    await ai.stop().catch(() => undefined);
    await queueEvents.close().catch(() => undefined);
    await queue.close().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
  // Wird dieser Prozess hart beendet, soll kein Worker zurückbleiben.
  process.on("exit", () => worker?.kill("SIGKILL"));
}

main().catch((err: unknown) => {
  console.error(err);
  worker?.kill("SIGKILL");
  process.exit(1);
});
