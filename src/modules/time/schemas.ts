import { z } from "zod";
import { TimeEntryStatus } from "@/generated/prisma/enums";

const id = z.string().min(1).max(64);
const day = z.iso.date();

export const createTimeEntrySchema = z.object({
  ticketId: id,
  serviceTypeId: id,
  workDate: day,
  durationMinutes: z.number().int().min(1, "Die Dauer muss mindestens 1 Minute betragen.").max(1440),
  /** undefined = Vorgabe der Leistungsart */
  billable: z.boolean().optional(),
  description: z.string().trim().min(3, "Bitte die Tätigkeit beschreiben.").max(2000),
  /** Aus einer Direktverbindung von TeamViewer übernommen – die Verbindung gilt danach als gebucht. */
  remoteConnectionId: id.optional(),
});
export type CreateTimeEntryInput = z.input<typeof createTimeEntrySchema>;

export const updateTimeEntrySchema = createTimeEntrySchema.omit({ ticketId: true, remoteConnectionId: true }).partial();
export type UpdateTimeEntryInput = z.input<typeof updateTimeEntrySchema>;

export const stopTimerSchema = z.object({
  serviceTypeId: id,
  description: z.string().trim().min(3, "Bitte die Tätigkeit beschreiben.").max(2000),
  billable: z.boolean().optional(),
  /** Vom Mitarbeiter bestätigte Dauer; ohne Angabe gilt die gemessene Zeit. */
  durationMinutes: z.number().int().min(1).max(1440).optional(),
});
export type StopTimerInput = z.input<typeof stopTimerSchema>;

export const timeEntryFilterSchema = z
  .object({
    from: day,
    to: day,
    organizationId: z.array(id),
    userId: z.array(id),
    status: z.array(z.enum(TimeEntryStatus)),
    billable: z.boolean(),
    ticketId: id,
  })
  .partial();
export type TimeEntryFilter = z.infer<typeof timeEntryFilterSchema>;

export const listTimeEntriesQuerySchema = z.object({
  filter: timeEntryFilterSchema.default({}),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(500).default(100),
});

export const entryIdsSchema = z.object({ ids: z.array(id).min(1).max(500) });

export const exportSchema = z.object({
  from: day.optional(),
  to: day.optional(),
  organizationId: z.array(id).optional(),
});
export type ExportInput = z.input<typeof exportSchema>;
