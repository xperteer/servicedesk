import { createECDH, randomBytes } from "node:crypto";
import { FakeGraph } from "../../support/fake-graph";

// Schlüssel für gespeicherte Zugangsdaten: je Testlauf neu erzeugt (kein fester Wert) und über die Umgebung an alle
// Prozesse weitergereicht – Webserver und Worker müssen denselben verwenden.
process.env.E2E_SETTINGS_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
// VAPID-Schlüsselpaar für Web Push: ebenfalls je Testlauf neu und für Webserver und Worker gleich.
if (!process.env.E2E_VAPID_PUBLIC_KEY || !process.env.E2E_VAPID_PRIVATE_KEY) {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  process.env.E2E_VAPID_PUBLIC_KEY = ecdh.getPublicKey().toString("base64url");
  process.env.E2E_VAPID_PRIVATE_KEY = Buffer.concat([Buffer.alloc(32 - ecdh.getPrivateKey().length), ecdh.getPrivateKey()]).toString("base64url");
}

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
  /** Nachbau der Public API von Lexware Office (im Hilfsprozess). */
  lexwarePort: PORT + 12,
  /** Nachbau der KI-Anbieter: Anthropic API, Amazon Bedrock, Azure OpenAI (im Hilfsprozess). */
  aiPort: PORT + 13,
  aiURL: `http://127.0.0.1:${PORT + 13}`,
  /** Nachbau der Web API von TeamViewer (im Hilfsprozess). */
  teamViewerPort: PORT + 14,
  databaseUrl: process.env.E2E_DATABASE_URL ?? "postgresql://servicedesk:servicedesk@localhost:5432/servicedesk_e2e",
  /** Eigene Redis-Datenbank, damit ein lokal laufender Entwicklungs-Worker die Jobs der Tests nicht mitverarbeitet. */
  redisUrl: process.env.E2E_REDIS_URL ?? "redis://localhost:6379/15",
  storageDir: process.env.E2E_STORAGE_DIR ?? "./storage/e2e",
  mailbox: "support@xperteer.example",
  /** Eigener Host des Kundenportals (Chromium löst *.localhost selbst zur eigenen Maschine auf). */
  portalHostname: "portal.localhost",
  portalURL: `http://portal.localhost:${PORT}`,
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
    SETTINGS_ENCRYPTION_KEY: process.env.E2E_SETTINGS_ENCRYPTION_KEY!,
    LEXWARE_API_BASE_URL: `http://127.0.0.1:${E2E.lexwarePort}`,
    TEAMVIEWER_API_BASE_URL: `http://127.0.0.1:${E2E.teamViewerPort}`,
    // KI: Sprachmodell gegen den Nachbau; den Azure-Endpunkt tragen die Tests in der Verwaltung ein.
    AI_ANTHROPIC_BASE_URL: `http://127.0.0.1:${E2E.aiPort}`,
    AI_BEDROCK_BASE_URL: `http://127.0.0.1:${E2E.aiPort}`,
    WEB_PUSH_VAPID_PUBLIC_KEY: process.env.E2E_VAPID_PUBLIC_KEY!,
    WEB_PUSH_VAPID_PRIVATE_KEY: process.env.E2E_VAPID_PRIVATE_KEY!,
    WEB_PUSH_SUBJECT: "mailto:it@xperteer.example",
  };
}
