import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decodeSettingsKey, parseEnv, resetEnvCache } from "./env";
import { decryptSecret, encryptSecret, SecretKeyMissingError, SecretUnreadableError, secretBoxConfigured } from "./secret-box";

const BASE = { DATABASE_URL: "postgresql://x@localhost/x" };

describe("Verschlüsselung gespeicherter Zugangsdaten", () => {
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.SETTINGS_ENCRYPTION_KEY;
    process.env.DATABASE_URL ??= BASE.DATABASE_URL;
    process.env.SETTINGS_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    resetEnvCache();
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.SETTINGS_ENCRYPTION_KEY;
    else process.env.SETTINGS_ENCRYPTION_KEY = saved;
    resetEnvCache();
  });

  it("verschlüsselt mit zufälligem IV und entschlüsselt wieder", () => {
    const a = encryptSecret("geheimer-schluessel-1234", "lexware.apiKey");
    const b = encryptSecret("geheimer-schluessel-1234", "lexware.apiKey");
    expect(a).toMatch(/^v1:[A-Za-z0-9+/]+=*$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain("geheimer");
    expect(decryptSecret(a, "lexware.apiKey")).toBe("geheimer-schluessel-1234");
  });

  it("erkennt veränderte Werte, einen anderen Zweck und einen anderen Schlüssel", () => {
    const value = encryptSecret("geheim", "lexware.apiKey");
    const raw = Buffer.from(value.slice(3), "base64");
    raw[raw.length - 1]! ^= 1;
    expect(() => decryptSecret(`v1:${raw.toString("base64")}`, "lexware.apiKey")).toThrow(SecretUnreadableError);
    expect(() => decryptSecret(value, "anderer.zweck")).toThrow(SecretUnreadableError);
    expect(() => decryptSecret("v2:abc", "lexware.apiKey")).toThrow(SecretUnreadableError);
    process.env.SETTINGS_ENCRYPTION_KEY = randomBytes(32).toString("hex");
    resetEnvCache();
    expect(() => decryptSecret(value, "lexware.apiKey", "Der gespeicherte API-Schlüssel")).toThrow(/Der gespeicherte API-Schlüssel lässt sich nicht entschlüsseln/);
  });

  it("verweigert das Speichern ohne konfigurierten Schlüssel", () => {
    delete process.env.SETTINGS_ENCRYPTION_KEY;
    resetEnvCache();
    expect(secretBoxConfigured()).toBe(false);
    expect(() => encryptSecret("geheim", "lexware.apiKey")).toThrow(SecretKeyMissingError);
  });

  it("prüft das Format von SETTINGS_ENCRYPTION_KEY beim Start", () => {
    expect(decodeSettingsKey(randomBytes(32).toString("base64"))?.length).toBe(32);
    expect(decodeSettingsKey(randomBytes(32).toString("hex"))?.length).toBe(32);
    expect(decodeSettingsKey(randomBytes(32).toString("base64url"))?.length).toBe(32);
    expect(decodeSettingsKey("zu-kurz")).toBeNull();
    expect(decodeSettingsKey(randomBytes(16).toString("base64"))).toBeNull();
    expect(() => parseEnv({ ...BASE, SETTINGS_ENCRYPTION_KEY: "zu-kurz" })).toThrow(/SETTINGS_ENCRYPTION_KEY/);
    expect(parseEnv({ ...BASE }).SETTINGS_ENCRYPTION_KEY).toBeUndefined();
  });

  it("verlangt in Produktion HTTPS für Lexware Office", () => {
    const prod = { ...BASE, APP_ENV: "production", APP_URL: "https://sd.example.com", ENTRA_TENANT_ID: "t", ENTRA_CLIENT_ID: "c", ENTRA_CLIENT_SECRET: "s" };
    expect(parseEnv(prod).LEXWARE_API_BASE_URL).toBe("https://api.lexware.io");
    expect(() => parseEnv({ ...prod, LEXWARE_API_BASE_URL: "http://api.lexware.io" })).toThrow(/LEXWARE_API_BASE_URL/);
  });
});
