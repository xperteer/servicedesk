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
  /** Verzeichnis mit den Dateien des Monitoring-Agenten und manifest.json (im Image gebaut: agent/build.sh). */
  AGENT_DIST_DIR: z.string().default("./agent-dist"),
  MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(200).default(25),

  AUTO_CLOSE_SOLVED_AFTER_DAYS: z.coerce.number().int().min(0).max(365).default(14),
  /** Gelöschte Tickets bleiben so viele Tage im Papierkorb und lassen sich wiederherstellen; danach endgültig gelöscht. */
  TICKET_TRASH_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(30),

  /**
   * Kundenlogos auf der Website der Kundendomain suchen (Standard: an). Mit `false` ruft die Anwendung keine
   * Kunden-Websites ab; Logos lassen sich dann nur hochladen.
   */
  LOGO_FETCH_ENABLED: z
    .enum(["true", "false", "1", "0"])
    .optional()
    .transform((v) => v === undefined || v === "true" || v === "1"),

  // ── E-Mail über Microsoft Graph (Phase 2) ──
  /** Adresse des gemeinsamen Support-Postfachs. Leer = E-Mail-Anbindung ausgeschaltet. */
  MAIL_MAILBOX: z.email("MAIL_MAILBOX muss eine gültige E-Mail-Adresse sein").optional(),
  /** Zugangsdaten der App-Registrierung für Graph; Standard sind die Werte der Anmeldung (ENTRA_…). */
  MAIL_GRAPH_TENANT_ID: z.string().optional(),
  MAIL_GRAPH_CLIENT_ID: z.string().optional(),
  MAIL_GRAPH_CLIENT_SECRET: z.string().optional(),
  MAIL_SYNC_INTERVAL_SECONDS: z.coerce.number().int().min(30, "mindestens 30 Sekunden").max(3600).default(60),
  /** Kürzel der Ticketkennung im Betreff, z. B. „[SD-1042]“. */
  MAIL_TICKET_TAG: z
    .string()
    .regex(/^[A-Z0-9]{2,8}$/, "2 bis 8 Zeichen aus A–Z und 0–9")
    .default("SD"),
  /** Obergrenze für die Summe der Anhänge einer ausgehenden E-Mail (Exchange Online erlaubt standardmäßig 35 MB je Nachricht einschließlich Kodierung). */
  MAIL_MAX_ATTACHMENTS_MB: z.coerce.number().int().min(1).max(100).default(20),
  /** Nur für Tests abweichend: Basisadressen von Microsoft Graph und der Microsoft-Anmeldung. */
  MAIL_GRAPH_BASE_URL: z.url().default("https://graph.microsoft.com/v1.0"),
  MAIL_LOGIN_BASE_URL: z.url().default("https://login.microsoftonline.com"),

  /**
   * Schlüssel (32 Byte, Base64 oder 64 Hex-Zeichen) für Geheimnisse, die Administratoren in der Oberfläche
   * hinterlegen – der API-Schlüssel für Lexware Office und die Zugangsdaten der KI-Anbieter. Ohne ihn lässt sich kein solches Geheimnis speichern.
   * Erzeugen: `openssl rand -base64 32`. Nicht wechseln: Damit verschlüsselte Werte müssten neu eingegeben werden.
   */
  SETTINGS_ENCRYPTION_KEY: z
    .string()
    .optional()
    .refine((v) => v === undefined || decodeSettingsKey(v) !== null, "muss 32 Byte lang sein – Base64 (z. B. `openssl rand -base64 32`) oder 64 Hex-Zeichen"),
  /** Nur für Tests abweichend: Basisadresse der Public API von Lexware Office. */
  LEXWARE_API_BASE_URL: z.url().default("https://api.lexware.io"),
  /** Nur für Tests abweichend: Basisadresse der Web API von TeamViewer (Fernwartung, Verwaltung → TeamViewer). */
  TEAMVIEWER_API_BASE_URL: z.url().default("https://webapi.teamviewer.com"),

  // ── KI (Phase 3) – Anbieter, Zugangsdaten und Modelle stellen Administratoren unter „Verwaltung“ → „KI“ ein ──
  /** Nur für Tests abweichend: Basisadresse der Anthropic API. */
  AI_ANTHROPIC_BASE_URL: z.url().default("https://api.anthropic.com"),
  /** Nur für Tests: Basisadresse von Amazon Bedrock. Leer = https://bedrock-runtime.<Region>.amazonaws.com */
  AI_BEDROCK_BASE_URL: z.url().optional(),
  /** Zeitlimit je Aufruf eines Sprachmodells in Sekunden (Wiederholungen bei Drosselung und Ausfällen kommen hinzu). */
  AI_TIMEOUT_SECONDS: z.coerce.number().int().min(10).max(600).default(90),

  // ── Kundenportal (docs/PORTAL.md) ──
  /**
   * Eigener Hostname des Kundenportals, z. B. support.xperteer.com (ohne https:// und ohne Pfad). Anfragen an diesen
   * Host erhalten nur das Portal; der Arbeitsbereich der Mitarbeiter ist dort nicht erreichbar. Leer: Das Portal ist nur
   * zum Entwickeln und Testen unter <APP_URL>/portal erreichbar.
   */
  PORTAL_HOSTNAME: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/, "ein Hostname ohne https://, Port und Pfad (z. B. support.xperteer.com)")
    .optional(),
  /** Eigene App-Registrierung „xperteer Support-Portal“ (mehrere Mandanten, nur Geschäftskonten). */
  PORTAL_ENTRA_CLIENT_ID: z.string().optional(),
  PORTAL_ENTRA_CLIENT_SECRET: z.string().optional(),
  /** Abmeldung im Kundenportal nach so vielen Stunden ohne Aktivität. */
  PORTAL_SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(24 * 7).default(4),
  /** Spätestens nach so vielen Stunden ist im Kundenportal eine erneute Anmeldung nötig. */
  PORTAL_SESSION_MAX_HOURS: z.coerce.number().int().min(1).max(24 * 30).default(24),

  // ── Web Push (docs/BENACHRICHTIGUNGEN.md) ──
  /**
   * VAPID-Schlüsselpaar, mit dem sich der Server bei den Push-Diensten der Browser ausweist (P-256, Base64url ohne
   * Auffüllung: öffentlich 65 Byte, privat 32 Byte). Erzeugen: `npx web-push generate-vapid-keys` – die Host-Installation
   * erzeugt und behält es selbst. Nicht wechseln: Alle Geräte müssten sich neu anmelden. Leer = Web Push ausgeschaltet.
   */
  WEB_PUSH_VAPID_PUBLIC_KEY: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{86,87}=?$/, "öffentlicher VAPID-Schlüssel (65 Byte, Base64url)")
    .optional(),
  WEB_PUSH_VAPID_PRIVATE_KEY: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{43}=?$/, "privater VAPID-Schlüssel (32 Byte, Base64url)")
    .optional(),
  /** Kontakt für die Betreiber der Push-Dienste: `mailto:…` oder eine https-Adresse. Standard: mailto: des Support-Postfachs. */
  WEB_PUSH_SUBJECT: z
    .string()
    .trim()
    .regex(/^(mailto:\S+@\S+|https:\/\/\S+)$/, "mailto:adresse oder https://…")
    .optional(),
});

/** Schlüssel aus SETTINGS_ENCRYPTION_KEY (Base64 oder Hex) – `null`, wenn er nicht genau 32 Byte ergibt. */
export function decodeSettingsKey(value: string): Buffer | null {
  const text = value.trim();
  if (/^[0-9a-fA-F]{64}$/.test(text)) return Buffer.from(text, "hex");
  if (!/^[A-Za-z0-9+/_-]{43}=?$/.test(text)) return null;
  const key = Buffer.from(text.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  return key.length === 32 ? key : null;
}

/** Aufgelöste Konfiguration der E-Mail-Anbindung (nur vorhanden, wenn `MAIL_MAILBOX` gesetzt ist). */
export type MailConfig = {
  /** Adresse des Support-Postfachs in Kleinbuchstaben. */
  mailbox: string;
  tenantId: string;
  clientId: string;
  clientSecret: string;
  graphBaseUrl: string;
  loginBaseUrl: string;
};

/** Aufgelöste Konfiguration von Web Push (nur vorhanden, wenn das VAPID-Schlüsselpaar gesetzt ist). */
export type WebPushConfig = { publicKey: string; privateKey: string; subject: string };

/** Aufgelöste Konfiguration des Kundenportals. */
export type PortalConfig = {
  /** Eigener Host des Portals; null: nur unter <APP_URL>/portal (Entwicklung und Tests). */
  hostname: string | null;
  /** Ursprung (Schema, Host, Port), unter dem Browser das Portal aufrufen. */
  origin: string;
  /** Pfad, unter dem die Seiten des Portals für den Browser liegen: "" auf dem eigenen Host, sonst "/portal". */
  pathPrefix: "" | "/portal";
  /** Umleitungs-URI der App-Registrierung. */
  redirectUri: string;
  entraConfigured: boolean;
  clientId: string | null;
  clientSecret: string | null;
};

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

export type Env = Omit<z.infer<typeof schema>, "APP_ENV" | "INITIAL_ADMIN_EMAILS"> & {
  APP_ENV: "development" | "test" | "production";
  INITIAL_ADMIN_EMAILS: string[];
  entraConfigured: boolean;
  devLoginEnabled: boolean;
  /** null = E-Mail-Anbindung ausgeschaltet (das System verhält sich wie ohne Phase 2). */
  mail: MailConfig | null;
  portal: PortalConfig;
  /** null = Web Push ausgeschaltet (Benachrichtigungen dann nur in der Anwendung und per E-Mail). */
  webPush: WebPushConfig | null;
};

/**
 * Kundenportal: eigener Host (Produktion: immer https) oder – ohne PORTAL_HOSTNAME – Unterpfad /portal der Anwendung.
 * Außerhalb der Produktion folgen Schema und Port APP_URL (z. B. http://portal.localhost:3200 in den E2E-Tests).
 */
function resolvePortal(raw: z.infer<typeof schema>, appEnv: "development" | "test" | "production"): PortalConfig {
  const app = new URL(raw.APP_URL);
  const hostname = raw.PORTAL_HOSTNAME ?? null;
  const clientId = raw.PORTAL_ENTRA_CLIENT_ID?.trim() || null;
  const clientSecret = raw.PORTAL_ENTRA_CLIENT_SECRET?.trim() || null;
  if (Boolean(clientId) !== Boolean(clientSecret)) {
    throw new Error("PORTAL_ENTRA_CLIENT_ID und PORTAL_ENTRA_CLIENT_SECRET müssen gemeinsam gesetzt sein (App-Registrierung „xperteer Support-Portal“).");
  }
  if (hostname) {
    if (hostname === app.hostname) throw new Error("PORTAL_HOSTNAME muss sich vom Host der Anwendung (APP_URL) unterscheiden – das Portal braucht einen eigenen Namen.");
    if (appEnv === "production" && !clientId && !LOCAL_HOSTS.includes(app.hostname)) {
      throw new Error("PORTAL_HOSTNAME ist gesetzt, aber PORTAL_ENTRA_CLIENT_ID und PORTAL_ENTRA_CLIENT_SECRET fehlen. Ohne App-Registrierung kann sich im Kundenportal niemand anmelden.");
    }
  }
  const origin = hostname ? (appEnv === "production" ? `https://${hostname}` : `${app.protocol}//${hostname}${app.port ? `:${app.port}` : ""}`) : app.origin;
  return {
    hostname,
    origin,
    pathPrefix: hostname ? "" : "/portal",
    redirectUri: `${origin}/api/portal/auth/callback`,
    entraConfigured: Boolean(clientId && clientSecret),
    clientId,
    clientSecret,
  };
}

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
    if (raw.NODE_ENV === "production" && !LOCAL_HOSTS.includes(host)) {
      throw new Error("AUTH_DEV_LOGIN ist in einem Produktions-Build nur zulässig, wenn APP_URL auf localhost zeigt.");
    }
    // Dasselbe gilt für den Host des Kundenportals (in den Tests z. B. portal.localhost).
    const portalHost = raw.PORTAL_HOSTNAME;
    if (raw.NODE_ENV === "production" && portalHost && portalHost !== "localhost" && !portalHost.endsWith(".localhost")) {
      throw new Error("AUTH_DEV_LOGIN ist in einem Produktions-Build nur zulässig, wenn PORTAL_HOSTNAME auf localhost zeigt.");
    }
  }
  if (APP_ENV === "production" && !entraConfigured) {
    throw new Error("In Produktion müssen ENTRA_TENANT_ID, ENTRA_CLIENT_ID und ENTRA_CLIENT_SECRET gesetzt sein.");
  }
  if (APP_ENV === "production" && new URL(raw.LEXWARE_API_BASE_URL).protocol !== "https:") {
    // Der API-Schlüssel für Lexware Office darf nie unverschlüsselt übertragen werden.
    throw new Error("In Produktion muss LEXWARE_API_BASE_URL mit https:// beginnen.");
  }
  if (APP_ENV === "production") {
    // Zugangsdaten und Ticketinhalte gehen an die KI-Anbieter nur verschlüsselt.
    for (const name of ["AI_ANTHROPIC_BASE_URL", "AI_BEDROCK_BASE_URL"] as const) {
      const value = raw[name];
      if (value && new URL(value).protocol !== "https:") throw new Error(`In Produktion muss ${name} mit https:// beginnen.`);
    }
  }
  if (APP_ENV === "production") {
    // Ohne HTTPS würde das Sitzungscookie unverschlüsselt übertragen. Ausnahme wie bei Entra ID selbst: localhost.
    const url = new URL(raw.APP_URL);
    if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
      throw new Error("In Produktion muss APP_URL mit https:// beginnen (Ausnahme: localhost).");
    }
  }

  let mail: MailConfig | null = null;
  if (raw.MAIL_MAILBOX) {
    const tenantId = raw.MAIL_GRAPH_TENANT_ID ?? raw.ENTRA_TENANT_ID;
    const clientId = raw.MAIL_GRAPH_CLIENT_ID ?? raw.ENTRA_CLIENT_ID;
    const clientSecret = raw.MAIL_GRAPH_CLIENT_SECRET ?? raw.ENTRA_CLIENT_SECRET;
    const missing = [
      tenantId ? null : "MAIL_GRAPH_TENANT_ID (oder ENTRA_TENANT_ID)",
      clientId ? null : "MAIL_GRAPH_CLIENT_ID (oder ENTRA_CLIENT_ID)",
      clientSecret ? null : "MAIL_GRAPH_CLIENT_SECRET (oder ENTRA_CLIENT_SECRET)",
    ].filter((name): name is string => name !== null);
    if (!tenantId || !clientId || !clientSecret) {
      throw new Error(
        `MAIL_MAILBOX ist gesetzt, aber die Zugangsdaten für Microsoft Graph sind unvollständig. Es fehlt: ${missing.join(", ")}. ` +
          "Setzen Sie die Werte oder entfernen Sie MAIL_MAILBOX, um die E-Mail-Anbindung auszuschalten.",
      );
    }
    if (APP_ENV === "production") {
      // Token und Postfachinhalte dürfen in Produktion nie unverschlüsselt übertragen werden.
      for (const name of ["MAIL_GRAPH_BASE_URL", "MAIL_LOGIN_BASE_URL"] as const) {
        if (new URL(raw[name]).protocol !== "https:") throw new Error(`In Produktion muss ${name} mit https:// beginnen.`);
      }
    }
    mail = {
      mailbox: raw.MAIL_MAILBOX.trim().toLowerCase(),
      tenantId,
      clientId,
      clientSecret,
      graphBaseUrl: raw.MAIL_GRAPH_BASE_URL.replace(/\/+$/, ""),
      loginBaseUrl: raw.MAIL_LOGIN_BASE_URL.replace(/\/+$/, ""),
    };
  }

  let webPush: WebPushConfig | null = null;
  const publicKey = raw.WEB_PUSH_VAPID_PUBLIC_KEY?.replace(/=+$/, "");
  const privateKey = raw.WEB_PUSH_VAPID_PRIVATE_KEY?.replace(/=+$/, "");
  if (Boolean(publicKey) !== Boolean(privateKey)) {
    throw new Error("WEB_PUSH_VAPID_PUBLIC_KEY und WEB_PUSH_VAPID_PRIVATE_KEY müssen gemeinsam gesetzt sein (oder beide leer: Web Push ausgeschaltet).");
  }
  if (publicKey && privateKey) {
    if (Buffer.from(publicKey, "base64url").length !== 65 || Buffer.from(publicKey, "base64url")[0] !== 4) throw new Error("WEB_PUSH_VAPID_PUBLIC_KEY ist kein öffentlicher P-256-Schlüssel (65 Byte, beginnt mit 0x04).");
    if (Buffer.from(privateKey, "base64url").length !== 32) throw new Error("WEB_PUSH_VAPID_PRIVATE_KEY ist kein privater P-256-Schlüssel (32 Byte).");
    const subject = raw.WEB_PUSH_SUBJECT ?? (raw.MAIL_MAILBOX ? `mailto:${raw.MAIL_MAILBOX.trim().toLowerCase()}` : `mailto:servicedesk@${new URL(raw.APP_URL).hostname}`);
    webPush = { publicKey, privateKey, subject };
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
    mail,
    portal: resolvePortal(raw, APP_ENV),
    webPush,
    LEXWARE_API_BASE_URL: raw.LEXWARE_API_BASE_URL.replace(/\/+$/, ""),
    AI_ANTHROPIC_BASE_URL: raw.AI_ANTHROPIC_BASE_URL.replace(/\/+$/, ""),
    AI_BEDROCK_BASE_URL: raw.AI_BEDROCK_BASE_URL?.replace(/\/+$/, ""),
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
