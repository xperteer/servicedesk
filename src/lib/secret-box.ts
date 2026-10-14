import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { decodeSettingsKey, env } from "@/lib/env";
import { AppError } from "@/lib/errors";

/**
 * Verschlüsselung von Geheimnissen, die Administratoren in der Oberfläche hinterlegen (z. B. der API-Schlüssel für
 * Lexware Office): AES-256-GCM mit dem Schlüssel SETTINGS_ENCRYPTION_KEY aus der Serverkonfiguration. In der
 * Datenbank steht nur „v1:“ + Base64(IV ‖ Tag ‖ Chiffrat). Der Verwendungszweck (`purpose`) geht als zusätzliche
 * authentifizierte Angabe ein: Ein Wert lässt sich nicht in ein anderes Feld umkopieren und dort entschlüsseln.
 */

const VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** SETTINGS_ENCRYPTION_KEY fehlt – Geheimnisse lassen sich weder speichern noch lesen. */
export class SecretKeyMissingError extends AppError {
  constructor() {
    super(
      "settings_key_missing",
      "Auf dem Server ist kein Schlüssel für gespeicherte Zugangsdaten eingerichtet (SETTINGS_ENCRYPTION_KEY). Bitte den Betrieb bitten, ihn zu setzen – bei der Installation über infra/host/install.sh geschieht das automatisch.",
      409,
    );
  }
}

/** Der gespeicherte Wert lässt sich mit dem aktuellen Schlüssel nicht entschlüsseln (Schlüssel gewechselt oder Daten beschädigt). */
export class SecretUnreadableError extends AppError {
  constructor(what: string) {
    super("secret_unreadable", `${what} lässt sich nicht entschlüsseln – vermutlich wurde SETTINGS_ENCRYPTION_KEY geändert (z. B. nach einer Wiederherstellung auf einem anderen Host). Bitte neu eingeben.`, 409);
  }
}

export function secretBoxConfigured(): boolean {
  return Boolean(env().SETTINGS_ENCRYPTION_KEY);
}

function key(): Buffer {
  const raw = env().SETTINGS_ENCRYPTION_KEY;
  const decoded = raw ? decodeSettingsKey(raw) : null;
  if (!decoded) throw new SecretKeyMissingError();
  return decoded;
}

export function encryptSecret(plain: string, purpose: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(Buffer.from(purpose, "utf8"));
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `${VERSION}:${Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64")}`;
}

/** Entschlüsselt einen mit `encryptSecret` erzeugten Wert; wirft `SecretUnreadableError`, wenn das nicht gelingt. */
export function decryptSecret(stored: string, purpose: string, what = "Der gespeicherte Wert"): string {
  const k = key();
  const [version, payload] = stored.split(":", 2);
  if (version !== VERSION || !payload) throw new SecretUnreadableError(what);
  const raw = Buffer.from(payload, "base64");
  if (raw.length < IV_BYTES + TAG_BYTES) throw new SecretUnreadableError(what);
  try {
    const decipher = createDecipheriv("aes-256-gcm", k, raw.subarray(0, IV_BYTES));
    decipher.setAAD(Buffer.from(purpose, "utf8"));
    decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString("utf8");
  } catch {
    throw new SecretUnreadableError(what);
  }
}
