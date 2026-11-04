import { api } from "@/lib/api";
import { clearSignatureMarker, learnSignatureMarker } from "@/modules/mail/signature-marker";

type P = { id: string };

/** „Signatur lernen“: die KI ermittelt das Signatur-Muster des Kunden aus seinen Nachrichten (nur mit KI-Erlaubnis). */
export const POST = api<P>({ permission: "customer.write" }, async ({ ctx, params }) => {
  return learnSignatureMarker(ctx, params.id);
});

/** Muster entfernen: danach wird wieder nur mit der eingebauten Erkennung eingeklappt. */
export const DELETE = api<P>({ permission: "customer.write" }, async ({ ctx, params }) => {
  await clearSignatureMarker(ctx, params.id);
  return { ok: true };
});
