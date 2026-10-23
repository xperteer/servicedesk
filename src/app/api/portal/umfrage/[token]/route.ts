import { parseBody } from "@/lib/api";
import { TooManyRequestsError } from "@/lib/errors";
import { RateLimiter } from "@/lib/rate-limit";
import { publicPortalApi } from "@/modules/portal/api";
import { surveyResponseSchema } from "@/modules/survey/schemas";
import { getSurveyByToken, respondToSurveyByToken } from "@/modules/survey/service";

/** Höchstens 30 Bewertungen je IP-Adresse in 10 Minuten (bremst Durchprobieren und Last). */
const limiter = new RateLimiter(30, 10 * 60 * 1000);

/**
 * Öffentliche Zufriedenheitsumfrage (ohne Anmeldung, Zugang über das signierte Token aus der E-Mail).
 * GET liest nur – E-Mail-Programme rufen Links vorab auf; gespeichert wird ausschließlich mit POST.
 */
export const GET = publicPortalApi<{ token: string }>(async ({ params }) => getSurveyByToken(params.token));

export const POST = publicPortalApi<{ token: string }>(async ({ req, params, ip, requestId }) => {
  if (!limiter.take(ip ?? "unbekannt")) throw new TooManyRequestsError("Zu viele Anfragen. Bitte versuchen Sie es in einigen Minuten erneut.");
  return respondToSurveyByToken(params.token, await parseBody(req, surveyResponseSchema), { ip, requestId });
});
