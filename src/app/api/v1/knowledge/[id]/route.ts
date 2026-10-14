import { api, parseBody } from "@/lib/api";
import { updateKnowledgeSchema } from "@/modules/knowledge/schemas";
import { deleteKnowledgeArticle, getKnowledgeArticle, updateKnowledgeArticle } from "@/modules/knowledge/service";

type P = { id: string };

/** `id` darf die interne ID oder die Artikelnummer sein. */
export const GET = api<P>({ permission: "ticket.read" }, ({ ctx, params }) => getKnowledgeArticle(ctx, params.id));

export const PATCH = api<P>({ permission: "knowledge.write" }, async ({ req, ctx, params }) => updateKnowledgeArticle(ctx, params.id, await parseBody(req, updateKnowledgeSchema)));

export const DELETE = api<P>({ permission: "knowledge.write" }, ({ ctx, params }) => deleteKnowledgeArticle(ctx, params.id));
