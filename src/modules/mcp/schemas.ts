import { z } from "zod";
import { ApiTokenScope } from "@/generated/prisma/enums";

export const createApiTokenSchema = z.object({
  name: z.string().trim().min(1, "Bitte einen Namen angeben, z. B. „Grok“.").max(80),
  scope: z.enum(ApiTokenScope).default("READ"),
  /** Gültigkeit in Tagen; null = unbegrenzt (bis zum Widerruf). */
  validDays: z.number().int().min(1).max(730).nullable().default(90),
});
export type CreateApiTokenInput = z.infer<typeof createApiTokenSchema>;

// ───────────────────────────── JSON-RPC 2.0 (MCP) ─────────────────────────────

export const jsonRpcIdSchema = z.union([z.string().max(200), z.number()]);

export const jsonRpcMessageSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: jsonRpcIdSchema.optional(),
  method: z.string().min(1).max(200),
  params: z.record(z.string(), z.unknown()).optional(),
});
export type JsonRpcMessage = z.infer<typeof jsonRpcMessageSchema>;

/** Antworten eines Clients auf (von uns nie gestellte) Anfragen: werden angenommen und ignoriert. */
export const jsonRpcResponseSchema = z.object({ jsonrpc: z.literal("2.0"), id: jsonRpcIdSchema, result: z.unknown().optional(), error: z.unknown().optional() });

export const toolCallParamsSchema = z.object({
  name: z.string().min(1).max(100),
  arguments: z.record(z.string(), z.unknown()).optional(),
});
