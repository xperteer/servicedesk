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
 * bleiben unangetastet – ihr Takt wird nicht zurückgesetzt. Ausnahme: Wurde das Intervall eines Jobs
 * in der Konfiguration geändert (z. B. MAIL_SYNC_INTERVAL_SECONDS), wird sein Zeitplan angepasst.
 */
export async function ensureSchedulers(queue: Queue): Promise<string[]> {
  const present = new Map((await queue.getJobSchedulers(0, -1)).map((scheduler) => [scheduler.key, scheduler.every]));
  const names = Object.keys(JOBS) as (keyof typeof JOBS)[];
  const missing = names.filter((name) => !present.has(name));
  const changed = names.filter((name) => present.has(name) && Number(present.get(name)) !== JOBS[name].everyMs);
  for (const name of [...missing, ...changed]) {
    await queue.upsertJobScheduler(name, { every: JOBS[name].everyMs }, { name, opts: JOB_OPTIONS });
  }
  return missing;
}
