import { api } from "@/lib/api";
import { getMeta } from "@/modules/catalog/service";

export const GET = api({}, ({ ctx }) => getMeta(ctx));
