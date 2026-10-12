/**
 * Basis-Stammdaten (idempotent): SLA-Richtlinien, Kategorien, Leistungsarten, Standardansichten.
 * Wird für jede Umgebung benötigt – auch für die Produktion.
 *
 *   npm run db:seed
 */
import "dotenv/config";
import type { TicketPriority } from "../src/generated/prisma/enums";
import { disconnectDb, prisma } from "../src/lib/db";
import { SYSTEM_VIEWS } from "../src/modules/tickets/views";

type Targets = Record<TicketPriority, [firstResponseMinutes: number, resolutionMinutes: number]>;

const SLA_POLICIES: { name: string; description: string; isDefault: boolean; targets: Targets }[] = [
  {
    name: "Standard",
    description: "Mo–Fr 8–17 Uhr. Reaktion und Lösung nach Priorität.",
    isDefault: true,
    targets: { LOW: [480, 2400], NORMAL: [240, 1440], HIGH: [120, 480], URGENT: [60, 240] },
  },
  {
    name: "Premium",
    description: "Verkürzte Fristen für Kunden mit Premium-Wartungsvertrag.",
    isDefault: false,
    targets: { LOW: [240, 960], NORMAL: [120, 480], HIGH: [60, 240], URGENT: [30, 120] },
  },
];

const CATEGORIES: [name: string, color: string][] = [
  ["SAP Business One", "blue"],
  ["Service Layer / DI API", "sky"],
  ["B1if / Integration", "teal"],
  ["EDI", "violet"],
  ["SQL Server", "amber"],
  ["SAP HANA", "orange"],
  ["Microsoft 365 / Azure", "green"],
  ["Entwicklung", "pink"],
  ["Sonstiges", "slate"],
];

const SERVICE_TYPES: { name: string; code: string; rate: number | null; billable: boolean }[] = [
  { name: "Support", code: "SUP", rate: 12000, billable: true },
  { name: "Fernwartung", code: "REM", rate: 12000, billable: true },
  { name: "Beratung", code: "BER", rate: 14000, billable: true },
  { name: "Entwicklung", code: "DEV", rate: 14500, billable: true },
  { name: "Projektleitung", code: "PL", rate: 15000, billable: true },
  { name: "Intern", code: "INT", rate: null, billable: false },
];

export async function seedBase(): Promise<void> {
  for (const policy of SLA_POLICIES) {
    const targets = (Object.entries(policy.targets) as [TicketPriority, [number, number]][]).map(([priority, [firstResponseMinutes, resolutionMinutes]]) => ({ priority, firstResponseMinutes, resolutionMinutes }));
    const existing = await prisma.slaPolicy.findUnique({ where: { name: policy.name } });
    if (!existing) {
      const hasDefault = (await prisma.slaPolicy.count({ where: { isDefault: true } })) > 0;
      await prisma.slaPolicy.create({ data: { name: policy.name, description: policy.description, isDefault: policy.isDefault && !hasDefault, targets: { create: targets } } });
    }
  }

  for (const [index, [name, color]] of CATEGORIES.entries()) {
    await prisma.category.upsert({ where: { name }, update: {}, create: { name, color, sortOrder: index * 10 } });
  }

  for (const [index, st] of SERVICE_TYPES.entries()) {
    await prisma.serviceType.upsert({
      where: { name: st.name },
      update: {},
      create: { name: st.name, code: st.code, defaultHourlyRateCents: st.rate, billableByDefault: st.billable, sortOrder: index * 10 },
    });
  }

  for (const [index, view] of SYSTEM_VIEWS.entries()) {
    await prisma.ticketView.upsert({
      where: { systemKey: view.systemKey },
      update: { name: view.name, filter: view.filter, sortField: view.sortField, sortDir: view.sortDir, position: index },
      create: { systemKey: view.systemKey, name: view.name, filter: view.filter, sortField: view.sortField, sortDir: view.sortDir, position: index },
    });
  }
}

// Direkter Aufruf (nicht beim Import durch seed-demo.ts)
if (process.argv[1]?.replace(/\\/g, "/").endsWith("prisma/seed.ts")) {
  seedBase()
    .then(() => console.log("Basis-Stammdaten sind vorhanden."))
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => disconnectDb());
}
