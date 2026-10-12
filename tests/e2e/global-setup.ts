import { execSync } from "node:child_process";
import pg from "pg";

/** Setzt die E2E-Datenbank zurück und legt Demo-Daten an. */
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
}
