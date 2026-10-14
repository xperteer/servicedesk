import { api } from "@/lib/api";
import { testLexwareConnection } from "@/modules/lexware/admin";

/** Verbindungstest gegen Lexware Office mit dem gespeicherten Schlüssel (nur lesende Aufrufe). */
export const POST = api({ permission: "lexware.manage" }, ({ ctx }) => testLexwareConnection(ctx));
