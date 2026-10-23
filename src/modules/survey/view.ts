import type { SatisfactionSurvey } from "@/generated/prisma/client";

/** Umfrage eines Tickets für die Ticketansicht (intern) – Bewertung, Kommentar des Kunden und Zeitpunkte. */
export function ticketSurveyView(survey: Pick<SatisfactionSurvey, "channel" | "sentAt" | "expiresAt" | "rating" | "feedback" | "respondedAt" | "firstRespondedAt"> | null) {
  if (!survey) return null;
  return {
    channel: survey.channel,
    sentAt: survey.sentAt,
    expiresAt: survey.expiresAt,
    rating: survey.rating,
    feedback: survey.feedback,
    respondedAt: survey.respondedAt,
    /** Wurde die Bewertung nach der ersten Antwort noch einmal geändert? */
    changed: Boolean(survey.respondedAt && survey.firstRespondedAt && survey.respondedAt.getTime() !== survey.firstRespondedAt.getTime()),
  };
}
export type TicketSurveyView = NonNullable<ReturnType<typeof ticketSurveyView>>;
