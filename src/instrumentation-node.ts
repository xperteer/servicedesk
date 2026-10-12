import { env } from "@/lib/env";
import { logger } from "@/lib/logger";

/** Konfigurationsprüfung beim Start – nur in der Node.js-Laufzeit (siehe instrumentation.ts). */
export function checkConfigurationOrExit(): void {
  try {
    const config = env();
    logger.info({ appEnv: config.APP_ENV, entra: config.entraConfigured, devLogin: config.devLoginEnabled }, "xperteer ServiceDesk gestartet");
    if (config.devLoginEnabled) logger.warn("Entwicklungs-Anmeldung ist aktiv (AUTH_DEV_LOGIN). Nicht für den Produktivbetrieb geeignet.");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Direkt auf stderr, damit die Meldung auch ohne Log-Transport sichtbar ist.
    console.error(`\nxperteer ServiceDesk startet nicht: ${message}\n`);
    process.exit(1);
  }
}
