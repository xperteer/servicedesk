import { api, parseBody } from "@/lib/api";
import { applySalutations, applySalutationsSchema, listSalutationSuggestions } from "@/modules/organizations/greeting-learning";

/** Ansprechpartner ohne Anrede, für die frühere Antworten Frau/Herr nahelegen. */
export const GET = api({ permission: "customer.write" }, ({ ctx }) => listSalutationSuggestions(ctx));

/** Ausgewählte Vorschläge übernehmen. */
export const POST = api({ permission: "customer.write" }, async ({ req, ctx }) => applySalutations(ctx, await parseBody(req, applySalutationsSchema)));
