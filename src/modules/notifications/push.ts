import webpush from "web-push";
import { env, type WebPushConfig } from "@/lib/env";
import { ValidationError } from "@/lib/errors";

/**
 * Web Push (RFC 8030/8291/8292) über das Paket `web-push`: Es verschlüsselt die Nachricht für das Gerät und signiert
 * die Anfrage mit dem VAPID-Schlüssel. Gesendet wird mit `fetch` (eigenes Zeitlimit, keine Proxy-Variablen), nur an
 * Adressen der bekannten Push-Dienste der Browser – sonst könnte ein angemeldeter Benutzer den Server über ein
 * präpariertes Abonnement beliebige Adressen aufrufen lassen (SSRF).
 */

export function webPushConfig(): WebPushConfig | null {
  return env().webPush;
}

/** Push-Dienste der Browser: Google (Chrome, Edge auf Android), Mozilla, Apple (Safari, iOS ab 16.4), Microsoft (Edge). */
const PUSH_SERVICE_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /\.notify\.windows\.com$/];

/**
 * Prüft die Adresse eines Abonnements. In Produktion nur https zu einem bekannten Push-Dienst; in Entwicklung und Tests
 * zusätzlich http/https auf localhost (Nachbildung eines Push-Dienstes).
 */
export function assertPushEndpoint(endpoint: string): void {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new ValidationError("Die Adresse des Push-Dienstes ist ungültig.");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (env().APP_ENV !== "production" && local && (url.protocol === "http:" || url.protocol === "https:")) return;
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443") || !PUSH_SERVICE_HOSTS.some((re) => re.test(url.hostname))) {
    throw new ValidationError("Dieser Push-Dienst wird nicht unterstützt. Bitte einen aktuellen Browser (Chrome, Edge, Firefox, Safari) verwenden.");
  }
}

/** Inhalt einer Push-Nachricht – bewusst knapp: Titel, Ticketnummer und Betreff, Ziel. Mehr steht nur in der Anwendung. */
export type PushPayload = { title: string; body: string; url: string; tag: string };

export type PushResult = { ok: true } | { ok: false; gone: boolean; status: number | null; error: string };

const PUSH_TIMEOUT_MS = 10_000;

export async function sendPush(subscription: { endpoint: string; p256dh: string; auth: string }, payload: PushPayload, options: { urgent?: boolean } = {}): Promise<PushResult> {
  const config = webPushConfig();
  if (!config) return { ok: false, gone: false, status: null, error: "Web Push ist nicht eingerichtet." };
  try {
    assertPushEndpoint(subscription.endpoint);
  } catch (err) {
    return { ok: false, gone: true, status: null, error: err instanceof Error ? err.message : String(err) };
  }
  const details = webpush.generateRequestDetails({ endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } }, JSON.stringify(payload), {
    vapidDetails: { subject: config.subject, publicKey: config.publicKey, privateKey: config.privateKey },
    // Eine Stunde aufheben, falls das Gerät gerade nicht erreichbar ist – danach ist die Meldung meist überholt.
    TTL: 3600,
    urgency: options.urgent ? "high" : "normal",
    contentEncoding: "aes128gcm",
  });
  let res: Response;
  try {
    res = await fetch(details.endpoint, { method: details.method, headers: details.headers as Record<string, string>, body: details.body ? new Uint8Array(details.body) : undefined, signal: AbortSignal.timeout(PUSH_TIMEOUT_MS), redirect: "error" });
  } catch (err) {
    return { ok: false, gone: false, status: null, error: `Push-Dienst nicht erreichbar (${err instanceof Error ? err.message : String(err)})` };
  }
  // Antworttext nur lesen, um die Verbindung freizugeben; er kann Kennungen des Dienstes enthalten und wird nicht gespeichert.
  await res.arrayBuffer().catch(() => undefined);
  if (res.ok) return { ok: true };
  // 404/410: Das Abonnement existiert nicht mehr (Gerät abgemeldet, App entfernt) – es wird gelöscht.
  const gone = res.status === 404 || res.status === 410;
  return { ok: false, gone, status: res.status, error: `Push-Dienst antwortet mit ${res.status}` };
}
