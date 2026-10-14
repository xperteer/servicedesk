import { api } from "@/lib/api";
import { reindexEmbeddings } from "@/modules/ai/admin";

/** Suchindex neu aufbauen: alle Tickets und Wissensartikel zur Neuberechnung vormerken (der Worker arbeitet sie ab). */
export const POST = api({ permission: "ai.manage" }, ({ ctx }) => reindexEmbeddings(ctx));
