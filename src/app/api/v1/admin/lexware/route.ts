import { api, parseBody } from "@/lib/api";
import { getLexwareSettings, updateLexwareSettings } from "@/modules/lexware/admin";
import { lexwareSettingsSchema } from "@/modules/lexware/schemas";

/** Lexware Office: Zustand und Einstellungen. Der API-Schlüssel wird nie ausgeliefert (nur „hinterlegt, endet auf …“). */
export const GET = api({ permission: "lexware.manage" }, ({ ctx }) => getLexwareSettings(ctx));

/** API-Schlüssel hinterlegen, ersetzen (`apiKey`) oder entfernen (`apiKey: null`); Abgleich ein- oder ausschalten (`enabled`). */
export const PATCH = api({ permission: "lexware.manage" }, async ({ req, ctx }) => updateLexwareSettings(ctx, await parseBody(req, lexwareSettingsSchema)));
