import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Schlüssel und Einrichtungscodes der Monitoring-Agenten. In der Datenbank liegt jeweils nur der SHA-256-Hash;
 * Schlüssel und Code werden genau einmal angezeigt bzw. ausgeliefert.
 *
 * Schlüssel: `sda1.<Agent-ID>.<32 zufällige Byte, base64url>`. Die Agent-ID im Schlüssel erlaubt das Nachschlagen
 * über den Primärschlüssel; verglichen wird anschließend der Hash in konstanter Zeit.
 */

export const AGENT_TOKEN_PREFIX = "sda1";
const TOKEN_PATTERN = /^sda1\.([a-z0-9]{20,40})\.([A-Za-z0-9_-]{43})$/;

/** Gültigkeit eines Einrichtungscodes. */
export const ENROLLMENT_CODE_TTL_MS = 24 * 60 * 60 * 1000;

/** 32 Zeichen ohne leicht verwechselbare (0/O, 1/I) – 12 Zeichen ergeben 60 Bit. */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 12;

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function newAgentToken(agentId: string): string {
  return `${AGENT_TOKEN_PREFIX}.${agentId}.${randomBytes(32).toString("base64url")}`;
}

/** Zerlegt einen Schlüssel; `null` bei falschem Format (dann gar nicht erst nachschlagen). */
export function parseAgentToken(token: string): { agentId: string } | null {
  const match = TOKEN_PATTERN.exec(token);
  return match ? { agentId: match[1]! } : null;
}

/** Vergleich des Schlüssels mit dem gespeicherten Hash in konstanter Zeit. */
export function agentTokenMatches(token: string, storedHash: string | null): boolean {
  if (!storedHash || !/^[0-9a-f]{64}$/.test(storedHash)) return false;
  const given = Buffer.from(sha256Hex(token), "hex");
  const stored = Buffer.from(storedHash, "hex");
  return given.length === stored.length && timingSafeEqual(given, stored);
}

/** Liest den Schlüssel aus `Authorization: Bearer …`. */
export function bearerToken(header: string | null): string | null {
  const match = /^Bearer\s+(\S{1,200})$/i.exec(header?.trim() ?? "");
  return match ? match[1]! : null;
}

/** Neuer Einrichtungscode, z. B. „K7QM-2XPA-9DHT“. */
export function newEnrollmentCode(): string {
  // 256 ist ein Vielfaches von 32 – jede Stelle ist damit gleichverteilt.
  const bytes = randomBytes(CODE_LENGTH);
  const chars = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8)}`;
}

/** Normalisiert eine Eingabe (Kleinbuchstaben, Leerzeichen, fehlende Bindestriche); `null`, wenn sie kein Code sein kann. */
export function normalizeEnrollmentCode(input: string): string | null {
  const chars = input.toUpperCase().replace(/[\s-]+/g, "");
  if (chars.length !== CODE_LENGTH || [...chars].some((c) => !CODE_ALPHABET.includes(c))) return null;
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8)}`;
}

export function enrollmentCodeHash(code: string): string | null {
  const normalized = normalizeEnrollmentCode(code);
  return normalized ? sha256Hex(`enroll:${normalized}`) : null;
}

// ───────────────────────────── Einrichtungsschlüssel je Kunde ─────────────────────────────

/** 16 Zeichen (80 Bit) – ein Schlüssel gilt länger und für mehrere Rechner, daher länger als der einmalige Code. */
const KEY_LENGTH = 16;

function grouped(chars: string): string {
  return chars.match(/.{4}/g)!.join("-");
}

/** Neuer Einrichtungsschlüssel eines Kunden, z. B. „K7QM-2XPA-9DHT-B4WS“. */
export function newEnrollKey(): string {
  return grouped([...randomBytes(KEY_LENGTH)].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join(""));
}

export function normalizeEnrollKey(input: string): string | null {
  const chars = input.toUpperCase().replace(/[\s-]+/g, "");
  if (chars.length !== KEY_LENGTH || [...chars].some((c) => !CODE_ALPHABET.includes(c))) return null;
  return grouped(chars);
}

export function enrollKeyHash(key: string): string | null {
  const normalized = normalizeEnrollKey(key);
  return normalized ? sha256Hex(`enrollkey:${normalized}`) : null;
}
