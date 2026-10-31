import { defineConfig, devices } from "@playwright/test";
import { appEnv, E2E, mailEnv } from "./tests/e2e/support/config";

/**
 * End-to-End-Tests gegen den Produktions-Build (`npm run build` vorher ausführen).
 * Eigene Datenbank, deren Name auf „_e2e“ enden muss – sie wird vor jedem Lauf geleert und mit Demo-Daten befüllt.
 *
 * Gestartet werden:
 *  - der Hilfsprozess `tests/e2e/support/mail-stack.ts`: Nachbau von Microsoft Graph (nur für Tests) und der echte
 *    Worker, der wie im Betrieb über Redis (E2E_REDIS_URL) abruft und sendet;
 *  - die Anwendung mit E-Mail-Anbindung und eigenem Host des Kundenportals (portal.localhost; Projekt „chromium“);
 *  - dieselbe Anwendung ohne `MAIL_MAILBOX` (Projekt „ohne-e-mail“): Dort verhält sie sich wie vor Phase 2.
 */
process.env.E2E_DATABASE_URL = E2E.databaseUrl;

const desktop = { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } };

export default defineConfig({
  testDir: "tests/e2e",
  globalSetup: "./tests/e2e/global-setup.ts",
  // Alle Tests teilen sich Datenbank und Server.
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  expect: { timeout: 8_000 },
  reporter: [["list"]],
  use: { baseURL: E2E.baseURL, locale: "de-DE", timezoneId: "Europe/Berlin", trace: "retain-on-failure", screenshot: "only-on-failure" },
  projects: [
    // Zuerst, solange die Datenbank noch keine E-Mails enthält.
    { name: "ohne-e-mail", testMatch: /mail-disabled\.spec\.ts$/, use: { ...desktop, baseURL: E2E.baseURLNoMail } },
    { name: "chromium", testIgnore: /mail-disabled\.spec\.ts$/, use: desktop },
  ],
  webServer: [
    {
      command: "node --import tsx tests/e2e/support/mail-stack.ts",
      url: `${E2E.controlURL}/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
    },
    {
      // Gestartet wie in der Produktion (infra/host/systemd/servicedesk-web.service).
      command: `node node_modules/next/dist/bin/next start -H localhost -p ${E2E.port}`,
      url: `${E2E.baseURL}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: { ...appEnv(), ...mailEnv(), APP_URL: E2E.baseURL, PORTAL_HOSTNAME: E2E.portalHostname, NODE_OPTIONS: "--dns-result-order=ipv4first" },
    },
    {
      command: `npx next start -p ${E2E.portNoMail}`,
      url: `${E2E.baseURLNoMail}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: { ...appEnv(), APP_URL: E2E.baseURLNoMail },
    },
  ],
});
