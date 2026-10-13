import type { Queue } from "bullmq";
import { JOBS } from "./jobs";

const JOB_OPTIONS = { removeOnComplete: 50, removeOnFail: 200 } as const;

/**
 * Stellt sicher, dass für jeden wiederkehrenden Job ein Zeitplan in Redis existiert, und
 * liefert die Namen der neu angelegten Zeitpläne.
 *
 * Der Worker ruft das beim Start und danach regelmäßig auf: Verliert Redis seine Daten
 * (Neustart ohne Persistenz, Austausch der Instanz), wären sonst alle Zeitpläne weg und die
 * Hintergrundjobs stünden still, obwohl der Worker-Prozess weiterläuft. Vorhandene Zeitpläne
 * bleiben unangetastet – ihr Takt wird nicht zurückgesetzt.
 */
export async function ensureSchedulers(queue: Queue): Promise<string[]> {
  const present = new Set((await queue.getJobSchedulers(0, -1)).map((scheduler) => scheduler.key));
  const missing = Object.keys(JOBS).filter((name) => !present.has(name));
  for (const name of missing) {
    await queue.upsertJobScheduler(name, { every: JOBS[name as keyof typeof JOBS].everyMs }, { name, opts: JOB_OPTIONS });
  }
  return missing;
}
