import { api, parseBody } from "@/lib/api";
import { updateConnectionSchema, updateRemoteConnection } from "@/modules/teamviewer/direct-service";

/** Kunde zuordnen (merkt sich das Gerät) bzw. verwerfen/wieder öffnen. Gebucht wird über die Zeiterfassung. */
export const PATCH = api<{ id: string }>({ permission: "time.write" }, async ({ req, ctx, params }) => updateRemoteConnection(ctx, params.id, await parseBody(req, updateConnectionSchema)));
