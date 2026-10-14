import { PrismaPg } from "@prisma/adapter-pg";
import { Client } from "pg";
import { PrismaClient, type Prisma } from "@/generated/prisma/client";
import { env } from "@/lib/env";

/** Prisma-Client oder Transaktions-Client – Services akzeptieren beides. */
export type Db = PrismaClient | Prisma.TransactionClient;

const globalForPrisma = globalThis as unknown as { __sdPrisma?: PrismaClient };

function client(): PrismaClient {
  globalForPrisma.__sdPrisma ??= new PrismaClient({
    adapter: new PrismaPg({ connectionString: env().DATABASE_URL }),
  });
  return globalForPrisma.__sdPrisma;
}

/**
 * Lazy-Proxy: Die Verbindung wird erst beim ersten Zugriff aufgebaut, damit Module
 * ohne gesetzte DATABASE_URL importiert werden können (z. B. beim Build).
 */
export const prisma: PrismaClient = new Proxy({} as PrismaClient, {
  get(_target, prop) {
    const c = client();
    const value = Reflect.get(c, prop, c);
    return typeof value === "function" ? value.bind(c) : value;
  },
  // Auch `"…" in prisma` muss den echten Client befragen, nicht das leere Platzhalterobjekt.
  has(_target, prop) {
    return Reflect.has(client(), prop);
  },
});

export async function disconnectDb(): Promise<void> {
  if (globalForPrisma.__sdPrisma) {
    await globalForPrisma.__sdPrisma.$disconnect();
    globalForPrisma.__sdPrisma = undefined;
  }
}

/**
 * Führt `fn` in einer Transaktion aus; ist `db` bereits eine Transaktion, wird sie weiterverwendet.
 *
 * Die Unterscheidung liest die Eigenschaft `$transaction` (ein Transaktions-Client hat sie nicht). Ein Test mit
 * dem `in`-Operator wäre beim Lazy-Proxy `prisma` ohne `has`-Falle immer falsch – dann liefe `fn` unbemerkt
 * OHNE Transaktion (so in Phase 1 bis zur Korrektur in Phase 2; siehe tests/integration/hardening.test.ts).
 */
export async function inTransaction<T>(db: Db, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  const start = (db as { $transaction?: unknown }).$transaction;
  if (typeof start === "function") {
    return (db as PrismaClient).$transaction(fn, { timeout: 20_000 });
  }
  return fn(db as Prisma.TransactionClient);
}

/** Erste Hälfte des zweiteiligen Sperrschlüssels – trennt die Sperren dieser Anwendung von anderen Nutzern der Datenbank. */
const ADVISORY_LOCK_NAMESPACE = 0x5344; // „SD“

/**
 * Führt `fn` unter einer datenbankweiten Sperre aus, sodass derselbe Vorgang nie gleichzeitig in zwei Prozessen
 * läuft (z. B. Postfach-Synchronisation in zwei Worker-Instanzen). Ist die Sperre vergeben, wird `fn` nicht
 * ausgeführt und `{ acquired: false }` geliefert – es wird nicht gewartet.
 *
 * Die Sperre hängt an einer eigenen Datenbankverbindung (Sitzungssperre): Stürzt der Prozess ab, gibt
 * PostgreSQL sie mit dem Ende der Verbindung von selbst frei.
 */
export async function withAdvisoryLock<T>(name: string, fn: () => Promise<T>): Promise<{ acquired: true; result: T } | { acquired: false }> {
  // Mit Zeitlimit für den Verbindungsaufbau: Ein nicht erreichbarer Datenbankserver darf den Job nicht endlos blockieren.
  const client = new Client({ connectionString: env().DATABASE_URL, connectionTimeoutMillis: 10_000 });
  // Bricht die Verbindung während `fn` ab, darf das den Prozess nicht beenden; die Sperre ist dann ohnehin frei.
  client.on("error", () => undefined);
  await client.connect();
  try {
    const { rows } = await client.query<{ locked: boolean }>("SELECT pg_try_advisory_lock($1, hashtext($2)) AS locked", [ADVISORY_LOCK_NAMESPACE, name]);
    if (!rows[0]?.locked) return { acquired: false };
    try {
      return { acquired: true, result: await fn() };
    } finally {
      await client.query("SELECT pg_advisory_unlock($1, hashtext($2))", [ADVISORY_LOCK_NAMESPACE, name]).catch(() => undefined);
    }
  } finally {
    await client.end().catch(() => undefined);
  }
}
