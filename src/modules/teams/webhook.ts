/**
 * Teams-Webhook-Adressen (docs/TEAMS.md). Nur Adressen, die Microsoft für eingehende Nachrichten ausgibt, und nur über
 * HTTPS ohne Zugangsdaten und ohne Umleitung: Die Adresse ist ein Geheimnis, und eine freie Adresse würde den Server
 * zu beliebigen Zielen schicken lassen (SSRF).
 */

const ALLOWED_HOST = /(^|\.)webhook\.office\.com$|\.logic\.azure\.com$|^outlook\.office\.com$|^outlook\.office365\.com$/i;

/** null, wenn die Adresse zulässig ist; sonst eine Meldung für die Oberfläche (ohne die Adresse selbst). */
export function isAllowedWebhookUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "Das ist keine gültige Adresse.";
  }
  if (url.protocol !== "https:") return "Die Adresse muss mit https:// beginnen.";
  if (url.username || url.password) return "Die Adresse darf keine Zugangsdaten enthalten.";
  if (url.port && url.port !== "443") return "Die Adresse darf keinen Port angeben.";
  if (!ALLOWED_HOST.test(url.hostname)) {
    return "Diese Adresse stammt nicht von Microsoft Teams. Erlaubt sind Workflow-Adressen (…logic.azure.com) und Kanal-Webhooks (…webhook.office.com).";
  }
  return null;
}
