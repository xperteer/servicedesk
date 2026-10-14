import { z } from "zod";
import { api, parseQuery } from "@/lib/api";
import { globalSearch } from "@/modules/search/service";

const querySchema = z.object({ q: z.string().max(200).default(""), semantic: z.enum(["1", "0", "true", "false"]).optional() });

/** Globale Suche; `semantic=1` ergänzt die Vektorsuche (Suchanfrage geht dafür an Azure OpenAI, siehe docs/AI.md). */
export const GET = api({}, ({ req, ctx }) => {
  const query = parseQuery(req, querySchema);
  return globalSearch(ctx, query.q, { semantic: query.semantic === "1" || query.semantic === "true" });
});
