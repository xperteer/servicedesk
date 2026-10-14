import { api } from "@/lib/api";
import { syncLexwareNow } from "@/modules/lexware/admin";

/** „Jetzt abgleichen“: Kunden aus Lexware Office sofort übernehmen (409, wenn ausgeschaltet oder bereits ein Lauf aktiv ist). */
export const POST = api({ permission: "lexware.manage" }, ({ ctx }) => syncLexwareNow(ctx));
