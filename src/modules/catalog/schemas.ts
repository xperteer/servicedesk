import { z } from "zod";
import { TicketPriority, UserRole } from "@/generated/prisma/enums";

const id = z.string().min(1).max(64);
const cents = z.number().int().min(0).max(100_000_00);

export const CATEGORY_COLORS = ["slate", "blue", "sky", "teal", "green", "amber", "orange", "red", "pink", "violet"] as const;

// Felder ohne `.default()` – sie werden auch für Teiländerungen genutzt.
const categoryFields = {
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(500).nullable(),
  color: z.enum(CATEGORY_COLORS),
  isActive: z.boolean(),
  sortOrder: z.number().int().min(0).max(10_000),
};
export const categorySchema = z.object(categoryFields).partial().required({ name: true });
export const updateCategorySchema = z.object(categoryFields).partial();

const serviceTypeFields = {
  name: z.string().trim().min(2).max(80),
  code: z.string().trim().max(40).nullable().transform((v) => v || null),
  defaultHourlyRateCents: cents.nullable(),
  billableByDefault: z.boolean(),
  isActive: z.boolean(),
  sortOrder: z.number().int().min(0).max(10_000),
};
export const serviceTypeSchema = z.object(serviceTypeFields).partial().required({ name: true });
export const updateServiceTypeSchema = z.object(serviceTypeFields).partial();

/** SLA-Richtlinien werden immer vollständig gespeichert (kein Teil-Update). */
export const slaPolicySchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    description: z.string().trim().max(500).nullable().optional(),
    isDefault: z.boolean(),
    timezone: z.string().min(3).max(60),
    workdays: z.array(z.number().int().min(1).max(7)).min(1).max(7),
    dayStartMinutes: z.number().int().min(0).max(1439),
    dayEndMinutes: z.number().int().min(1).max(1440),
    /** Feiertage (Verwaltung → SLA → Feiertage) unterbrechen die Uhr; aus für durchgehende Richtlinien. */
    observeHolidays: z.boolean().default(true),
    targets: z
      .array(
        z.object({
          priority: z.enum(TicketPriority),
          firstResponseMinutes: z.number().int().min(1).max(100_000),
          resolutionMinutes: z.number().int().min(1).max(1_000_000),
        }),
      )
      .min(1)
      .max(4),
  })
  .refine((p) => p.dayStartMinutes < p.dayEndMinutes, { message: "Das Ende der Geschäftszeit muss nach dem Beginn liegen.", path: ["dayEndMinutes"] })
  .refine((p) => new Set(p.targets.map((t) => t.priority)).size === p.targets.length, { message: "Jede Priorität darf nur einmal vorkommen.", path: ["targets"] })
  .refine((p) => p.targets.every((t) => t.firstResponseMinutes <= t.resolutionMinutes), { message: "Die Reaktionszeit darf die Lösungszeit nicht überschreiten.", path: ["targets"] });

const userFields = {
  email: z.email().transform((v) => v.toLowerCase()),
  name: z.string().trim().min(2).max(120),
  // Angaben für die E-Mail-Signatur; leer = keine Angabe.
  jobTitle: z.string().trim().max(120).transform((v) => v || null).nullable(),
  phone: z.string().trim().max(40).regex(/^[0-9+()\/\s.-]*$/, "nur Ziffern, Leerzeichen und + ( ) / . -").transform((v) => v || null).nullable(),
  mobile: z.string().trim().max(40).regex(/^[0-9+()\/\s.-]*$/, "nur Ziffern, Leerzeichen und + ( ) / . -").transform((v) => v || null).nullable(),
  role: z.enum(UserRole),
  isActive: z.boolean(),
  restrictedToOrganizations: z.boolean(),
  organizationIds: z.array(id).max(1000),
};
export const createUserSchema = z.object(userFields).partial().required({ email: true, name: true });
export const updateUserSchema = z.object(userFields).omit({ email: true }).partial();
