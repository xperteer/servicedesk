import { Redis } from "ioredis";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";

/**
 * Redis für kurzlebige Daten der Web-Anwendung (Anwesenheit im Ticket, modules/presence). Die Web-Anwendung bleibt ohne
 * Redis voll funktionsfähig: Ist Redis nicht erreichbar, schlagen Befehle sofort fehl (keine Warteschlange, kurze
 * Fristen), und die Aufrufer verzichten auf die Funktion.
 */

const globalForRedis = globalThis as unknown as { __sdRedis?: Redis };

export function redis(): Redis {
  if (!globalForRedis.__sdRedis) {
    const client = new Redis(env().REDIS_URL, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: 2_000,
      commandTimeout: 2_000,
      // Nach einem Ausfall in größer werdenden Abständen neu verbinden (höchstens alle 10 s).
      retryStrategy: (times) => Math.min(times * 500, 10_000),
    });
    let warned = false;
    client.on("error", (err: Error) => {
      if (!warned) logger.warn({ err: err.message }, "Redis für die Anwesenheit im Ticket nicht erreichbar");
      warned = true;
    });
    client.on("ready", () => {
      warned = false;
    });
    globalForRedis.__sdRedis = client;
  }
  return globalForRedis.__sdRedis;
}

/** Stellt die Verbindung bei Bedarf her (ohne zu warten, wenn sie bereits besteht oder gerade aufgebaut wird). */
export async function redisReady(): Promise<Redis> {
  const client = redis();
  if (client.status === "wait" || client.status === "end") await client.connect();
  return client;
}

/** Nur für Tests und das Beenden: Verbindung schließen. */
export async function disconnectRedis(): Promise<void> {
  const client = globalForRedis.__sdRedis;
  globalForRedis.__sdRedis = undefined;
  if (client) await client.quit().catch(() => client.disconnect());
}
