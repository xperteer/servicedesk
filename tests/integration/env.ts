import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/** Verbindungsdaten der Testdatenbank. Der Name muss auf „_test“ enden – Tests leeren alle Tabellen. */
export function testDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL ?? "postgresql://servicedesk:servicedesk@localhost:5432/servicedesk_test";
  const dbName = new URL(url).pathname.replace(/^\//, "");
  if (!dbName.endsWith("_test")) {
    throw new Error(`TEST_DATABASE_URL zeigt auf „${dbName}“. Aus Sicherheitsgründen muss der Datenbankname auf „_test“ enden.`);
  }
  return url;
}

export function applyTestEnv(): void {
  process.env.DATABASE_URL = testDatabaseUrl();
  process.env.APP_ENV = "test";
  process.env.APP_URL = "http://localhost:3000";
  process.env.AUTH_DEV_LOGIN = "true";
  process.env.LOG_LEVEL = "silent";
  process.env.REDIS_URL = process.env.TEST_REDIS_URL ?? process.env.REDIS_URL ?? "redis://localhost:6379";
  process.env.STORAGE_DIR ??= mkdtempSync(path.join(tmpdir(), "sd-test-storage-"));
  // Je Testlauf ein neuer Schlüssel für gespeicherte Zugangsdaten (Lexware-API-Schlüssel) – nie ein fester Wert.
  process.env.SETTINGS_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
}
