import { api } from "@/lib/api";
import { getDashboard } from "@/modules/dashboard/service";

/** Kennzahlen der Startseite (Trend, Prioritäten, Fälligkeiten, Wiedervorlagen, Kundenantworten, Zufriedenheit). */
export const GET = api({ permission: "ticket.read" }, async ({ ctx }) => getDashboard(ctx));
