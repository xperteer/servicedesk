import type { ConnectionOptions } from "bullmq";

export const QUEUE_NAME = "servicedesk-jobs";

/** Wandelt eine Redis-URL (redis:// oder rediss://) in BullMQ-Verbindungsoptionen um. */
export function redisConnection(url: string): ConnectionOptions {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    username: u.username ? decodeURIComponent(u.username) : undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
    db: u.pathname.length > 1 ? Number(u.pathname.slice(1)) : undefined,
    tls: u.protocol === "rediss:" ? {} : undefined,
    // Von BullMQ für blockierende Worker-Verbindungen gefordert.
    maxRetriesPerRequest: null,
  };
}
