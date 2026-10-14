import { api, parseBody, parseQuery } from "@/lib/api";
import { createKnowledgeSchema, listKnowledgeQuerySchema } from "@/modules/knowledge/schemas";
import { createKnowledgeArticle, listKnowledgeArticles } from "@/modules/knowledge/service";

export const GET = api({ permission: "ticket.read" }, ({ req, ctx }) => listKnowledgeArticles(ctx, parseQuery(req, listKnowledgeQuerySchema)));

export const POST = api({ permission: "knowledge.write" }, async ({ req, ctx }) => createKnowledgeArticle(ctx, await parseBody(req, createKnowledgeSchema)));
