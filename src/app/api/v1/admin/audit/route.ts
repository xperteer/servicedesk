import { z } from "zod";
import { api, parseQuery } from "@/lib/api";
import { listAuditLog } from "@/modules/users/service";

const querySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(100),
  action: z.string().max(60).optional(),
  entityType: z.string().max(60).optional(),
});

export const GET = api({ permission: "audit.read" }, ({ req, ctx }) => listAuditLog(ctx, parseQuery(req, querySchema)));
