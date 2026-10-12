import { execSync } from "node:child_process";
import { testDatabaseUrl } from "./env";

/**
 * Bringt die Testdatenbank vor dem Testlauf auf den aktuellen Migrationsstand.
 * Mit SD_SKIP_TEST_MIGRATE=1 wird der Schritt übersprungen (wenn die DB extern vorbereitet wurde).
 */
export default function globalSetup(): void {
  const url = testDatabaseUrl();
  if (process.env.SD_SKIP_TEST_MIGRATE === "1") return;
  execSync("npx prisma migrate deploy", { stdio: "inherit", env: { ...process.env, DATABASE_URL: url } });
}
