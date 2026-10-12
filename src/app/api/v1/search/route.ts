import { z } from "zod";
import { api, parseQuery } from "@/lib/api";
import { globalSearch } from "@/modules/search/service";

export const GET = api({}, ({ req, ctx }) => globalSearch(ctx, parseQuery(req, z.object({ q: z.string().max(200).default("") })).q));
