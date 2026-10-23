import { parseBody } from "@/lib/api";
import { portalApi } from "@/modules/portal/api";
import { ticketNumberSchema } from "@/modules/portal/schemas";
import { surveyResponseSchema } from "@/modules/survey/schemas";
import { getPortalSurvey, respondToSurveyInPortal } from "@/modules/survey/service";

/** Zufriedenheitsumfrage zum Ticket im Kundenportal (nur die des angemeldeten Ansprechpartners); null ohne Umfrage. */
export const GET = portalApi<{ number: string }>(async ({ ctx, params }) => ({ survey: await getPortalSurvey(ctx, ticketNumberSchema.parse(params.number)) }));

export const POST = portalApi<{ number: string }>(async ({ req, ctx, params }) => respondToSurveyInPortal(ctx, ticketNumberSchema.parse(params.number), await parseBody(req, surveyResponseSchema)));
