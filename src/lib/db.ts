import { PrismaPg } from "@prisma/adapter-pg";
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
});

export async function disconnectDb(): Promise<void> {
  if (globalForPrisma.__sdPrisma) {
    await globalForPrisma.__sdPrisma.$disconnect();
    globalForPrisma.__sdPrisma = undefined;
  }
}

/** Führt `fn` in einer Transaktion aus; ist `db` bereits eine Transaktion, wird sie weiterverwendet. */
export async function inTransaction<T>(db: Db, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  if ("$transaction" in db && typeof db.$transaction === "function") {
    return (db as PrismaClient).$transaction(fn, { timeout: 20_000 });
  }
  return fn(db as Prisma.TransactionClient);
}
