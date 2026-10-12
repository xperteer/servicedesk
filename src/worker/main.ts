/**
 * Hintergrund-Worker (eigener Prozess): plant wiederkehrende Jobs über BullMQ/Redis ein
 * und führt sie aus. Start: `npm run worker` (für Logs empfiehlt sich SD_SERVICE_NAME=worker)
 */
import "dotenv/config";
import { Queue, Worker } from "bullmq";
import { disconnectDb } from "@/lib/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { JOBS, type JobName } from "./jobs";
import { QUEUE_NAME, redisConnection } from "./queue";

async function main() {
  const connection = redisConnection(env().REDIS_URL);
  const queue = new Queue(QUEUE_NAME, { connection });

  // Wiederkehrende Jobs registrieren (idempotent – mehrere Worker-Instanzen sind unkritisch).
  for (const [name, job] of Object.entries(JOBS)) {
    await queue.upsertJobScheduler(name, { every: job.everyMs }, { name, opts: { removeOnComplete: 50, removeOnFail: 200 } });
  }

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

  worker.on("failed", (job, err) => logger.error({ job: job?.name, err }, "Job fehlgeschlagen"));
  worker.on("error", (err) => logger.error({ err }, "Worker-Fehler"));
  logger.info({ jobs: Object.keys(JOBS) }, "Worker gestartet");

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "Worker wird beendet");
    await worker.close();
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
