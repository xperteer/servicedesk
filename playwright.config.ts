import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-End-Tests gegen den Produktions-Build (`npm run build` vorher ausführen).
 * Eigene Datenbank, deren Name auf „_e2e“ enden muss – sie wird vor jedem Lauf geleert und mit Demo-Daten befüllt.
 */
const PORT = Number(process.env.E2E_PORT ?? 3200);
const DATABASE_URL = process.env.E2E_DATABASE_URL ?? "postgresql://servicedesk:servicedesk@localhost:5432/servicedesk_e2e";
const baseURL = `http://127.0.0.1:${PORT}`;

process.env.E2E_DATABASE_URL = DATABASE_URL;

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
  use: { baseURL, locale: "de-DE", timezoneId: "Europe/Berlin", trace: "retain-on-failure", screenshot: "only-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }],
  webServer: {
    command: `npx next start -p ${PORT}`,
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      APP_ENV: "test",
      APP_URL: baseURL,
      DATABASE_URL,
      AUTH_DEV_LOGIN: "true",
      STORAGE_DIR: process.env.E2E_STORAGE_DIR ?? "./storage/e2e",
      LOG_LEVEL: "warn",
    },
  },
});
