import { z } from "zod";

/**
 * Verweise auf Zugangsdaten im Passwort-Tresor (Keeper). Erlaubt sind nur https-Adressen der Keeper-Rechenzentren –
 * kein Passwort, kein anderer Dienst. Ohne Node-Abhängigkeiten (auch im Browser verwendet).
 */
export const KEEPER_HOSTS = ["keepersecurity.com", "keepersecurity.eu", "keepersecurity.com.au", "keepersecurity.ca", "keepersecurity.jp", "govcloud.keepersecurity.us"] as const;

export function isKeeperUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
    const host = url.hostname.toLowerCase();
    return KEEPER_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

export const vaultLinkSchema = z.object({
  label: z.string().trim().min(1, "Bitte eine Bezeichnung angeben, z. B. „SAP B1 Server“.").max(80),
  url: z
    .string()
    .trim()
    .max(2000)
    .refine(isKeeperUrl, "Nur Links zu Keeper sind erlaubt (https://keepersecurity.com/… bzw. keepersecurity.eu). Bitte den Link aus Keeper kopieren – nie ein Passwort eintragen."),
});
export type VaultLinkInput = z.input<typeof vaultLinkSchema>;
export const updateVaultLinkSchema = vaultLinkSchema.partial().extend({ position: z.number().int().min(0).max(1000).optional() });
