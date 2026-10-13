import { FakeGraph } from "../../support/fake-graph";

/**
 * Gemeinsame Einstellungen der End-to-End-Umgebung: Ports, Datenbank, Redis und die Zugangsdaten des
 * Graph-Nachbaus. Wird von der Playwright-Konfiguration, dem Hilfsprozess (`mail-stack.ts`) und den Tests gelesen.
 */
const PORT = Number(process.env.E2E_PORT ?? 3200);

export const E2E = {
  /** Anwendung mit E-Mail-Anbindung (gegen den Graph-Nachbau). */
  port: PORT,
  baseURL: `http://127.0.0.1:${PORT}`,
  /** Dieselbe Anwendung ohne `MAIL_MAILBOX` – für die Tests „E-Mail nicht eingerichtet“. */
  portNoMail: PORT + 1,
  baseURLNoMail: `http://127.0.0.1:${PORT + 1}`,
  graphPort: PORT + 10,
  controlPort: PORT + 11,
  controlURL: `http://127.0.0.1:${PORT + 11}`,
  databaseUrl: process.env.E2E_DATABASE_URL ?? "postgresql://servicedesk:servicedesk@localhost:5432/servicedesk_e2e",
  /** Eigene Redis-Datenbank, damit ein lokal laufender Entwicklungs-Worker die Jobs der Tests nicht mitverarbeitet. */
  redisUrl: process.env.E2E_REDIS_URL ?? "redis://localhost:6379/15",
  storageDir: process.env.E2E_STORAGE_DIR ?? "./storage/e2e",
  mailbox: "support@xperteer.example",
} as const;

/** Umgebungsvariablen, mit denen Anwendung und Worker den Graph-Nachbau statt Microsoft Graph ansprechen (nur Tests). */
export function mailEnv(): Record<string, string> {
  const fake = new FakeGraph(E2E.mailbox);
  return {
    MAIL_MAILBOX: E2E.mailbox,
    MAIL_GRAPH_TENANT_ID: fake.tenantId,
    MAIL_GRAPH_CLIENT_ID: fake.clientId,
    MAIL_GRAPH_CLIENT_SECRET: fake.clientSecret,
    MAIL_GRAPH_BASE_URL: `http://127.0.0.1:${E2E.graphPort}/v1.0`,
    MAIL_LOGIN_BASE_URL: `http://127.0.0.1:${E2E.graphPort}`,
    MAIL_SYNC_INTERVAL_SECONDS: "30",
    // Kleine Obergrenze, damit sich „Anhänge zu groß für eine E-Mail“ mit einer handlichen Datei prüfen lässt.
    MAIL_MAX_ATTACHMENTS_MB: "1",
  };
}

/** Gemeinsame Umgebung von Webserver und Worker. */
export function appEnv(): Record<string, string> {
  return {
    APP_ENV: "test",
    DATABASE_URL: E2E.databaseUrl,
    REDIS_URL: E2E.redisUrl,
    AUTH_DEV_LOGIN: "true",
    STORAGE_DIR: E2E.storageDir,
    LOG_LEVEL: "warn",
  };
}
