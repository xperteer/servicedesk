import { z } from "zod";

/**
 * Zentrale, validierte Konfiguration. Wird beim ersten Zugriff gelesen (nicht beim Import),
 * damit der Build ohne Laufzeit-Umgebung funktioniert.
 */
const bool = z
  .enum(["true", "false", "1", "0", ""])
  .optional()
  .transform((v) => v === "true" || v === "1");

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_ENV: z.enum(["development", "test", "production"]).optional(),
  APP_URL: z.url().default("http://localhost:3000"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),

  DATABASE_URL: z.string().min(1, "DATABASE_URL fehlt"),
  REDIS_URL: z.string().default("redis://localhost:6379"),

  ENTRA_TENANT_ID: z.string().optional(),
  ENTRA_CLIENT_ID: z.string().optional(),
  ENTRA_CLIENT_SECRET: z.string().optional(),
  ENTRA_AUTO_PROVISION: bool,
  INITIAL_ADMIN_EMAILS: z.string().optional(),

  AUTH_DEV_LOGIN: bool,
  /** Abmeldung nach so vielen Stunden ohne Aktivität. */
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(24 * 30).default(12),
  /** Spätestens nach so vielen Stunden ist eine erneute Anmeldung nötig – unabhängig von der Aktivität. */
  SESSION_MAX_HOURS: z.coerce.number().int().min(1).max(24 * 90).default(24 * 7),

  STORAGE_DIR: z.string().default("./storage"),
  MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(200).default(25),

  AUTO_CLOSE_SOLVED_AFTER_DAYS: z.coerce.number().int().min(0).max(365).default(14),
});

export type Env = Omit<z.infer<typeof schema>, "APP_ENV" | "INITIAL_ADMIN_EMAILS"> & {
  APP_ENV: "development" | "test" | "production";
  INITIAL_ADMIN_EMAILS: string[];
  entraConfigured: boolean;
  devLoginEnabled: boolean;
};

export function parseEnv(source: Record<string, string | undefined>): Env {
  const cleaned = Object.fromEntries(Object.entries(source).map(([k, v]) => [k, v === "" ? undefined : v]));
  const parsed = schema.safeParse(cleaned);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Ungültige Konfiguration – ${details}`);
  }
  const raw = parsed.data;
  const APP_ENV = raw.APP_ENV ?? (raw.NODE_ENV === "production" ? "production" : raw.NODE_ENV);
  const entraConfigured = Boolean(raw.ENTRA_TENANT_ID && raw.ENTRA_CLIENT_ID && raw.ENTRA_CLIENT_SECRET);

  if (raw.AUTH_DEV_LOGIN) {
    // Die Entwicklungs-Anmeldung darf niemals in einer Produktivumgebung erreichbar sein (fail closed).
    if (APP_ENV === "production") {
      throw new Error("AUTH_DEV_LOGIN darf mit APP_ENV=production nicht aktiviert sein.");
    }
    if (raw.NODE_ENV === "production" && APP_ENV !== "test") {
      throw new Error("AUTH_DEV_LOGIN ist in einem Produktions-Build nur mit APP_ENV=test (automatisierte Tests) zulässig.");
    }
    // Testläufe finden lokal statt: Ein öffentlich erreichbarer Server darf den Adapter nie anbieten.
    const host = new URL(raw.APP_URL).hostname;
    if (raw.NODE_ENV === "production" && !["localhost", "127.0.0.1", "[::1]"].includes(host)) {
      throw new Error("AUTH_DEV_LOGIN ist in einem Produktions-Build nur zulässig, wenn APP_URL auf localhost zeigt.");
    }
  }
  if (APP_ENV === "production" && !entraConfigured) {
    throw new Error("In Produktion müssen ENTRA_TENANT_ID, ENTRA_CLIENT_ID und ENTRA_CLIENT_SECRET gesetzt sein.");
  }
  if (APP_ENV === "production") {
    // Ohne HTTPS würde das Sitzungscookie unverschlüsselt übertragen. Ausnahme wie bei Entra ID selbst: localhost.
    const url = new URL(raw.APP_URL);
    if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
      throw new Error("In Produktion muss APP_URL mit https:// beginnen (Ausnahme: localhost).");
    }
  }

  return {
    ...raw,
    APP_ENV,
    INITIAL_ADMIN_EMAILS: (raw.INITIAL_ADMIN_EMAILS ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
    entraConfigured,
    devLoginEnabled: raw.AUTH_DEV_LOGIN,
  };
}

let cached: Env | undefined;

export function env(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}

/** Nur für Tests: Konfiguration neu einlesen. */
export function resetEnvCache(): void {
  cached = undefined;
}
