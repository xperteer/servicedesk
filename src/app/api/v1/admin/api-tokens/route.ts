import { api, parseBody } from "@/lib/api";
import { createApiTokenSchema } from "@/modules/mcp/schemas";
import { createApiToken, listApiTokens } from "@/modules/mcp/tokens";

/** MCP-Zugang: Tokens und Adresse des Zugangs. Tokens selbst werden nie ausgeliefert (nur „endet auf …“). */
export const GET = api({ permission: "apitoken.manage" }, ({ ctx }) => listApiTokens(ctx));

/** Neues Token – handelt im Namen des anlegenden Administrators. Das Token steht nur in dieser Antwort. */
export const POST = api({ permission: "apitoken.manage" }, async ({ req, ctx }) => createApiToken(ctx, await parseBody(req, createApiTokenSchema)));
