import { execSync } from "node:child_process";
import pg from "pg";
import { E2E } from "./support/config";
import { mail } from "./support/mail";

/**
 * Setzt die E2E-Datenbank zurück, legt Demo-Daten an und startet danach den Worker.
 * (Playwright startet die Server aus `webServer` vor diesem Schritt; der Worker folgt erst hier, damit er nicht
 * in die geleerte Datenbank hineinarbeitet.)
 */
export default async function globalSetup(): Promise<void> {
  const url = process.env.E2E_DATABASE_URL!;
  const dbName = new URL(url).pathname.replace(/^\//, "");
  if (!dbName.endsWith("_e2e")) throw new Error(`E2E_DATABASE_URL zeigt auf „${dbName}“. Der Datenbankname muss auf „_e2e“ enden.`);
  const env = { ...process.env, DATABASE_URL: url, APP_ENV: "test", LOG_LEVEL: "silent" };

  if (process.env.SD_SKIP_TEST_MIGRATE !== "1") execSync("npx prisma migrate deploy", { stdio: "inherit", env });

  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const tables = await client.query<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`);
    if (tables.rows.length) await client.query(`TRUNCATE ${tables.rows.map((t) => `"${t.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`);
    await client.query(`ALTER SEQUENCE "Ticket_number_seq" RESTART WITH 1000`);
  } finally {
    await client.end();
  }
  execSync("node --import tsx prisma/seed-demo.ts", { stdio: "inherit", env });

  // Postfach-Zeile mit einem Stichtag kurz vor Testbeginn: Übernommen werden nur E-Mails, die danach eingehen.
  const seeded = new pg.Client({ connectionString: url });
  await seeded.connect();
  try {
    await seeded.query(
      `INSERT INTO "Mailbox" (id, address, "syncFromAt", "updatedAt") VALUES ('e2e-mailbox', $1, (now() AT TIME ZONE 'utc') - interval '1 minute', now() AT TIME ZONE 'utc')
       ON CONFLICT (address) DO UPDATE SET "syncFromAt" = EXCLUDED."syncFromAt"`,
      [E2E.mailbox],
    );
  } finally {
    await seeded.end();
  }
  await mail.startWorker();
}
