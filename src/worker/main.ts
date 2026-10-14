/**
 * Hintergrund-Worker (eigener Prozess): plant wiederkehrende Jobs über BullMQ/Redis ein
 * und führt sie aus. Start: `npm run worker` (für Logs empfiehlt sich SD_SERVICE_NAME=worker)
 */
import "dotenv/config";
import { Queue, Worker } from "bullmq";
import { disconnectDb } from "@/lib/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { startAnalysisLoop } from "@/modules/ai/analysis";
import { ensureMailbox, mailConfig } from "@/modules/mail/mailbox";
import { JOBS, type JobName } from "./jobs";
import { QUEUE_NAME, redisConnection } from "./queue";
import { ensureSchedulers } from "./schedulers";

/** Abstand, in dem geprüft wird, ob die Zeitpläne in Redis noch vorhanden sind. */
const SCHEDULER_CHECK_MS = 60_000;

/**
 * Wartet beim Start begrenzt auf Redis. Ohne Verbindung (falsche Adresse, abgelehntes Kennwort)
 * versucht die Bibliothek es endlos weiter – der Prozess liefe scheinbar gesund, ohne je einen Job
 * auszuführen. Stattdessen beendet er sich mit klarer Meldung; der Container wird neu gestartet.
 */
async function waitForRedis(queue: Queue, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Redis ist nach ${Math.round(timeoutMs / 1000)} s nicht erreichbar oder lehnt die Anmeldung ab (REDIS_URL prüfen).`)), timeoutMs);
  });
  try {
    await Promise.race([queue.waitUntilReady(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const connection = redisConnection(env().REDIS_URL);
  const queue = new Queue(QUEUE_NAME, { connection });
  // Verbindungsfehler während des Wartens protokollieren statt als unbehandeltes Ereignis abzustürzen.
  queue.on("error", (err) => logger.error({ err: err.message }, "Redis-Verbindung der Queue gestört"));
  await waitForRedis(queue, Number(process.env.WORKER_REDIS_TIMEOUT_MS ?? 30_000));

  // E-Mail-Anbindung: Postfach-Zeile sicherstellen. Ab ihrem Anlegezeitpunkt werden eingehende Nachrichten übernommen.
  if (mailConfig()) {
    try {
      const mailbox = await ensureMailbox();
      logger.info({ mailbox: mailbox.address, syncFromAt: mailbox.syncFromAt, intervalSeconds: env().MAIL_SYNC_INTERVAL_SECONDS }, "E-Mail-Anbindung aktiv");
    } catch (err) {
      // Kein Grund, den Start abzubrechen: Der Job `mail.sync` legt die Zeile bei seinem nächsten Lauf an.
      logger.error({ err }, "Postfach konnte beim Start nicht eingerichtet werden");
    }
  } else {
    logger.info("E-Mail-Anbindung ausgeschaltet (MAIL_MAILBOX nicht gesetzt)");
  }

  // Wiederkehrende Jobs registrieren (idempotent – mehrere Worker-Instanzen sind unkritisch).
  await ensureSchedulers(queue);
  // Selbstheilung: Nach einem Datenverlust in Redis fehlen die Zeitpläne – dann neu anlegen.
  const schedulerCheck = setInterval(() => {
    ensureSchedulers(queue)
      .then((restored) => {
        if (restored.length > 0) logger.warn({ jobs: restored }, "Zeitpläne fehlten in Redis und wurden neu angelegt");
      })
      .catch((err: unknown) => logger.error({ err }, "Zeitpläne konnten nicht geprüft werden"));
  }, SCHEDULER_CHECK_MS);

  const worker = new Worker(
    QUEUE_NAME,
    async (job) => {
      const definition = JOBS[job.name as JobName];
      if (!definition) throw new Error(`Unbekannter Job: ${job.name}`);
      const started = Date.now();
      const result = await definition.run();
      const interesting = typeof result === "number" ? result > 0 : Object.values(result as Record<string, number>).some((n) => n > 0);
      logger[interesting ? "info" : "debug"]({ job: job.name, ms: Date.now() - started, result }, "Job ausgeführt");
      return result;
    },
    { connection, concurrency: 1 },
  );

  // KI-Analysen laufen neben der Job-Queue (eigene Schleife, höchstens zwei gleichzeitig): Ein langsamer KI-Aufruf
  // hält so weder E-Mail-Versand noch andere Jobs auf.
  const stopAnalyses = startAnalysisLoop();

  worker.on("failed", (job, err) => logger.error({ job: job?.name, err }, "Job fehlgeschlagen"));
  worker.on("error", (err) => logger.error({ err }, "Worker-Fehler"));
  logger.info({ jobs: Object.keys(JOBS) }, "Worker gestartet");

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "Worker wird beendet");
    clearInterval(schedulerCheck);
    await worker.close();
    await stopAnalyses();
    await queue.close();
    await disconnectDb();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  logger.fatal({ err }, "Worker konnte nicht gestartet werden");
  process.exit(1);
});
