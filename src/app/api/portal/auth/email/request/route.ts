import { z } from "zod";
import { parseBody } from "@/lib/api";
import { env } from "@/lib/env";
import { isLang } from "@/lib/language";
import { publicPortalApi } from "@/modules/portal/api";
import { requestEmailLogin } from "@/modules/portal/email-login";
import { safePortalReturnTo } from "@/modules/portal/entra";
import { assertLoginRate } from "@/modules/portal/rate-limits";

const schema = z.object({ email: z.email().max(320), returnTo: z.string().max(500).optional(), language: z.string().max(5).optional() });

/** Anmeldung per E-Mail anfordern: Link und Code an die Adresse, falls sie freigeschaltet ist (Antwort immer gleich). */
export const POST = publicPortalApi(async ({ req, ip, requestId }) => {
  assertLoginRate(ip);
  const input = await parseBody(req, schema);
  return requestEmailLogin({ email: input.email, returnTo: safePortalReturnTo(input.returnTo, env().portal.pathPrefix), language: isLang(input.language) ? input.language : "DE" }, { ip, requestId });
});
