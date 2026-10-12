import "dotenv/config";
import { defineConfig } from "prisma/config";

// Prisma 7: Verbindungs-URL und Migrationspfad werden hier konfiguriert (nicht mehr im Schema).
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "node --import tsx prisma/seed.ts",
  },
  datasource: {
    url: process.env.DATABASE_URL ?? "postgresql://servicedesk:servicedesk@localhost:5432/servicedesk",
  },
});
