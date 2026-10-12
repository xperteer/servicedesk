import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";

/** Leert alle Tabellen der Testdatenbank und setzt Zähler zurück. */
export async function resetDb(): Promise<void> {
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  const list = tables.map((t) => `"${t.tablename}"`).join(", ");
  await prisma.$executeRawUnsafe(`TRUNCATE ${list} RESTART IDENTITY CASCADE`);
  await prisma.$executeRawUnsafe(`ALTER SEQUENCE "Ticket_number_seq" RESTART WITH 1000`);
}

/** Mo–Fr 08:00–17:00 Europe/Berlin */
export const SLA_TARGETS = {
  LOW: { firstResponseMinutes: 480, resolutionMinutes: 2400 },
  NORMAL: { firstResponseMinutes: 240, resolutionMinutes: 1440 },
  HIGH: { firstResponseMinutes: 120, resolutionMinutes: 480 },
  URGENT: { firstResponseMinutes: 30, resolutionMinutes: 240 },
} as const;

export async function seedFixtures() {
  await resetDb();
  const [admin, agent, restricted] = await Promise.all([
    prisma.user.create({ data: { email: "admin@test.local", name: "Ada Admin", role: "ADMIN" } }),
    prisma.user.create({ data: { email: "agent@test.local", name: "Ben Agent", role: "AGENT" } }),
    prisma.user.create({ data: { email: "restricted@test.local", name: "Rita Restricted", role: "AGENT", restrictedToOrganizations: true } }),
  ]);
  const sla = await prisma.slaPolicy.create({
    data: {
      name: "Standard",
      isDefault: true,
      targets: { create: Object.entries(SLA_TARGETS).map(([priority, t]) => ({ priority: priority as keyof typeof SLA_TARGETS, ...t })) },
    },
    include: { targets: true },
  });
  const [orgA, orgB] = await Promise.all([
    prisma.organization.create({ data: { name: "Alpha Maschinenbau GmbH", customerNumber: "K10001", defaultHourlyRateCents: 11000 } }),
    prisma.organization.create({ data: { name: "Beta Logistik AG", customerNumber: "K10002" } }),
  ]);
  await prisma.userOrganizationAccess.create({ data: { userId: restricted.id, organizationId: orgA.id } });
  const [contactA, contactB] = await Promise.all([
    prisma.contact.create({ data: { organizationId: orgA.id, firstName: "Anna", lastName: "Albrecht", email: "anna@alpha.example", isPrimary: true } }),
    prisma.contact.create({ data: { organizationId: orgB.id, firstName: "Bernd", lastName: "Bauer", email: "bernd@beta.example", isPrimary: true } }),
  ]);
  const [support, development, internal] = await Promise.all([
    prisma.serviceType.create({ data: { name: "Support", code: "SUP", defaultHourlyRateCents: 12000 } }),
    prisma.serviceType.create({ data: { name: "Entwicklung", code: "DEV", defaultHourlyRateCents: 14000 } }),
    prisma.serviceType.create({ data: { name: "Intern", code: "INT", billableByDefault: false } }),
  ]);
  const contractA = await prisma.supportContract.create({
    data: {
      organizationId: orgA.id,
      name: "Wartungsvertrag Alpha",
      validFrom: new Date("2026-01-01T00:00:00Z"),
      hourlyRateCents: 13000,
      includedMinutes: 600,
      quotaPeriod: "MONTH",
      roundingMode: "UP",
      roundingIncrementMinutes: 15,
      isDefault: true,
      slaPolicyId: sla.id,
      rates: { create: [{ serviceTypeId: development.id, hourlyRateCents: 15000 }] },
    },
  });
  const category = await prisma.category.create({ data: { name: "SAP Business One", color: "blue" } });

  const ctx = (user: { id: string; email: string; name: string; role: "ADMIN" | "AGENT" }, orgIds?: string[]): Ctx => ({
    actorType: "USER",
    user: { id: user.id, email: user.email, name: user.name, role: user.role },
    scope: orgIds ? { kind: "restricted", organizationIds: orgIds } : { kind: "all" },
  });

  return {
    admin,
    agent,
    restricted,
    sla,
    orgA,
    orgB,
    contactA,
    contactB,
    support,
    development,
    internal,
    contractA,
    category,
    adminCtx: ctx(admin),
    agentCtx: ctx(agent),
    restrictedCtx: ctx(restricted, [orgA.id]),
  };
}
export type Fixtures = Awaited<ReturnType<typeof seedFixtures>>;

export const html = (text: string) => `<p>${text}</p>`;
