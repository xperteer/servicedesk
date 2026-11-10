import { z } from "zod";
import { MonitorCheckType, MonitorResultStatus, TicketPriority } from "@/generated/prisma/enums";
import { wellFormed } from "@/lib/text";

/**
 * Eingabeschemata des Monitorings – gemeinsam für Verwaltung (API, Oberfläche) und die Agent-Schnittstelle.
 * Bewusst ohne Node-Abhängigkeiten: wird auch im Browser verwendet (Formulare der Verwaltung).
 *
 * Grundsatz: Der Agent führt ausschließlich die fest eingebauten Prüfarten mit diesen Parametern aus –
 * es gibt keine Prüfart, die einen Befehl, ein Skript oder einen Programmpfad entgegennimmt.
 */

const id = z.string().trim().min(1).max(40);

/** Steuerzeichen entfernen, Leerraum zusammenfassen, kürzen – für Texte, die der Agent meldet (nicht vertrauenswürdig). */
export function cleanAgentText(value: string, max: number): string {
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim();
  return wellFormed(text.slice(0, max));
}

/** Hostname (RFC 1123), IPv4- oder IPv6-Adresse. Interne Namen sind ausdrücklich erlaubt – geprüft wird beim Kunden. */
const HOSTNAME = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9_-]{0,62}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9_-]{0,62}[A-Za-z0-9])?)*\.?$/;
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const IPV6 = /^\[?[0-9A-Fa-f:.]{2,45}\]?$/;

export function isValidHost(value: string): boolean {
  if (IPV4.test(value)) return true;
  if (value.includes(":")) return IPV6.test(value) && value.split(":").length >= 3;
  return HOSTNAME.test(value);
}

const host = z
  .string()
  .trim()
  .min(1, "Bitte einen Rechnernamen oder eine IP-Adresse angeben.")
  .max(253)
  .refine(isValidHost, "Ungültiger Rechnername oder ungültige IP-Adresse.");

const timeoutMs = (fallback: number) => z.coerce.number().int().min(500, "mindestens 500 ms").max(30_000, "höchstens 30 s").default(fallback);

export const tcpParamsSchema = z.strictObject({
  host,
  port: z.coerce.number().int().min(1, "Port 1–65535").max(65_535, "Port 1–65535"),
  timeoutMs: timeoutMs(5_000),
});

export const httpParamsSchema = z.strictObject({
  url: z
    .string()
    .trim()
    .max(2_000)
    .refine((value) => {
      try {
        const url = new URL(value);
        return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password && isValidHost(url.hostname);
      } catch {
        return false;
      }
    }, "Bitte eine vollständige Adresse mit http:// oder https:// angeben (ohne Zugangsdaten)."),
  expectStatus: z.coerce.number().int().min(100).max(599).default(200),
  /** Optionaler Suchtext, der in der Antwort vorkommen muss (höchstens die ersten 256 KB werden gelesen). */
  contains: z
    .string()
    .trim()
    .max(200)
    .optional()
    .transform((v) => (v ? v : undefined)),
  /** Warnen, wenn das Zertifikat in weniger als so vielen Tagen abläuft (nur https). */
  certWarnDays: z.coerce.number().int().min(1).max(365).optional(),
  timeoutMs: timeoutMs(10_000),
});

export const windowsServiceParamsSchema = z.strictObject({
  /** Dienstname (nicht Anzeigename), z. B. „MSSQLSERVER“. */
  name: z
    .string()
    .trim()
    .min(1, "Bitte den Dienstnamen angeben.")
    .max(256)
    .regex(/^[^\\/\u0000-\u001f"]+$/, "Der Dienstname darf keine Schrägstriche, Anführungszeichen oder Steuerzeichen enthalten."),
});

export const pingParamsSchema = z.strictObject({
  host,
  timeoutMs: timeoutMs(3_000),
});

export const diskParamsSchema = z.strictObject({
  /** Laufwerk oder Verzeichnis beim Agenten, z. B. „C:\“ oder „/var“. */
  path: z
    .string()
    .trim()
    .min(1, "Bitte ein Laufwerk oder Verzeichnis angeben.")
    .max(260)
    .regex(/^(?:[A-Za-z]:\\?(?:[^\u0000-\u001f"*?<>|]*)|\/[^\u0000-\u001f]*)$/, "Bitte ein absolutes Laufwerk („C:\\“) oder Verzeichnis („/var“) angeben."),
  minFreePercent: z.coerce.number().int().min(1).max(99).default(10),
});

export const CHECK_PARAM_SCHEMAS = {
  TCP: tcpParamsSchema,
  HTTP: httpParamsSchema,
  WINDOWS_SERVICE: windowsServiceParamsSchema,
  PING: pingParamsSchema,
  DISK: diskParamsSchema,
} as const satisfies Record<MonitorCheckType, z.ZodType>;

export type CheckParams = {
  TCP: z.infer<typeof tcpParamsSchema>;
  HTTP: z.infer<typeof httpParamsSchema>;
  WINDOWS_SERVICE: z.infer<typeof windowsServiceParamsSchema>;
  PING: z.infer<typeof pingParamsSchema>;
  DISK: z.infer<typeof diskParamsSchema>;
};

/** Prüft die Parameter zu einer Prüfart; Fehlerpfade beginnen mit `params`. */
export function parseCheckParams<T extends MonitorCheckType>(type: T, params: unknown): CheckParams[T] {
  const result = CHECK_PARAM_SCHEMAS[type].safeParse(params);
  if (result.success) return result.data as CheckParams[T];
  throw new z.ZodError(result.error.issues.map((issue) => ({ ...issue, path: ["params", ...issue.path] })));
}

/** Kurzbeschreibung des Prüfziels für Listen, z. B. „sql01:1433“ oder „C:\ ≥ 10 % frei“. */
export function describeTarget(type: MonitorCheckType, params: unknown): string {
  const p = (params ?? {}) as Record<string, unknown>;
  switch (type) {
    case "TCP":
      return `${String(p.host ?? "?")}:${String(p.port ?? "?")}`;
    case "HTTP":
      return String(p.url ?? "?");
    case "WINDOWS_SERVICE":
      return `Dienst ${String(p.name ?? "?")}`;
    case "PING":
      return String(p.host ?? "?");
    case "DISK":
      return `${String(p.path ?? "?")} ≥ ${String(p.minFreePercent ?? "?")} % frei`;
  }
}

export const CHECK_TYPE_LABEL: Record<MonitorCheckType, string> = {
  TCP: "TCP-Port",
  HTTP: "HTTP(S)",
  WINDOWS_SERVICE: "Windows-Dienst",
  PING: "Ping",
  DISK: "Plattenplatz",
};

const checkBase = {
  name: z.string().trim().min(2, "Der Name muss mindestens 2 Zeichen haben.").max(120),
  intervalSeconds: z.coerce.number().int().min(30, "mindestens 30 Sekunden").max(3_600, "höchstens 1 Stunde").default(60),
  /** null = Vorgabe aus den Einstellungen. */
  failureThreshold: z.coerce.number().int().min(1).max(20).nullish(),
  enabled: z.boolean().default(true),
};

export const createCheckSchema = z
  .object({ agentId: id, type: z.enum(MonitorCheckType), params: z.unknown(), ...checkBase })
  .transform((input, ctx) => {
    const parsed = CHECK_PARAM_SCHEMAS[input.type].safeParse(input.params);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) ctx.addIssue({ code: "custom", message: issue.message, path: ["params", ...issue.path] });
      return z.NEVER;
    }
    return { ...input, params: parsed.data as Record<string, unknown> };
  });
export type CreateCheckInput = z.input<typeof createCheckSchema>;
export type CreateCheckData = z.output<typeof createCheckSchema>;

/** Änderung einer Prüfung: `type` und `params` nur gemeinsam (die Parameter werden gegen die – ggf. neue – Art geprüft). */
export const updateCheckSchema = z
  .object({
    name: checkBase.name,
    intervalSeconds: z.coerce.number().int().min(30).max(3_600),
    failureThreshold: z.coerce.number().int().min(1).max(20).nullable(),
    enabled: z.boolean(),
    type: z.enum(MonitorCheckType),
    params: z.unknown(),
  })
  .partial()
  .refine((v) => (v.type === undefined) === (v.params === undefined), { message: "Art und Parameter nur gemeinsam ändern.", path: ["params"] });
export type UpdateCheckInput = z.input<typeof updateCheckSchema>;

export const createAgentSchema = z.object({
  organizationId: id,
  name: z.string().trim().min(2, "Der Name muss mindestens 2 Zeichen haben.").max(120),
});
export type CreateAgentInput = z.input<typeof createAgentSchema>;

/** Einrichtungsschlüssel eines Kunden: gilt für mehrere Rechner, läuft ab. */
export const createEnrollKeySchema = z.object({
  organizationId: id,
  validDays: z.coerce.number().int().min(1, "mindestens 1 Tag").max(90, "höchstens 90 Tage").default(14),
  maxAgents: z.coerce.number().int().min(1, "mindestens 1 Rechner").max(500, "höchstens 500 Rechner").default(25),
});
export type CreateEnrollKeyInput = z.input<typeof createEnrollKeySchema>;

export const updateAgentSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    /** false = sperren: der Schlüssel wird abgelehnt, die Prüfungen ruhen. */
    isActive: z.boolean(),
  })
  .partial();
export type UpdateAgentInput = z.input<typeof updateAgentSchema>;

const isoDateTime = z.iso.datetime({ offset: true });

export const createMaintenanceSchema = z
  .object({
    organizationId: id,
    /** null = alle Prüfungen und Agenten des Kunden. */
    checkId: id.nullish(),
    startsAt: isoDateTime,
    endsAt: isoDateTime,
    reason: z
      .string()
      .trim()
      .max(300)
      .nullish()
      .transform((v) => v || null),
  })
  .refine((v) => new Date(v.endsAt).getTime() > new Date(v.startsAt).getTime(), { message: "Das Ende muss nach dem Beginn liegen.", path: ["endsAt"] })
  .refine((v) => new Date(v.endsAt).getTime() - new Date(v.startsAt).getTime() <= 31 * 86_400_000, { message: "Ein Wartungsfenster dauert höchstens 31 Tage.", path: ["endsAt"] });
export type CreateMaintenanceInput = z.input<typeof createMaintenanceSchema>;

export const monitorSettingsSchema = z
  .object({
    ticketPriority: z.enum(TicketPriority),
    failureThreshold: z.coerce.number().int().min(1).max(20),
    /** Agenten holen sich neue Versionen selbst vom ServiceDesk. */
    agentAutoUpdate: z.boolean(),
  })
  .partial();
export type MonitorSettingsInput = z.input<typeof monitorSettingsSchema>;

export const overviewQuerySchema = z.object({
  organizationId: id.optional(),
  problems: z
    .enum(["1", "0", "true", "false"])
    .optional()
    .transform((v) => v === "1" || v === "true"),
});

// ───────────────────────────── Agent-Schnittstelle (/api/agent/v1) ─────────────────────────────

/** Texte des Agenten werden großzügig angenommen und gekürzt – eine zu lange Meldung soll kein Ergebnis verwerfen. */
const agentText = (max: number) =>
  z
    .string()
    .max(10_000)
    .transform((v) => cleanAgentText(v, max))
    .optional();

/** Angaben, die der Agent über sich meldet – nur zur Anzeige. */
export const agentInfoSchema = z.object({
  hostname: agentText(255),
  version: agentText(40),
  os: agentText(80),
});

export const enrollSchema = z.object({
  code: z.string().trim().min(8).max(40),
  ...agentInfoSchema.shape,
});
export type EnrollInput = z.input<typeof enrollSchema>;

/** Höchstzahl Ergebnisse je Anfrage – der Agent sendet größere Mengen in mehreren Teilen. */
export const MAX_RESULTS_PER_REQUEST = 500;

export const agentResultSchema = z.object({
  checkId: id,
  at: isoDateTime,
  status: z.enum(MonitorResultStatus),
  latencyMs: z.coerce.number().int().min(0).max(3_600_000).nullish(),
  message: agentText(500).nullable(),
  /** Hinweis ohne Störung (z. B. Zertifikat läuft bald ab). */
  warning: agentText(300).nullable(),
});
export type AgentResultInput = z.input<typeof agentResultSchema>;

export const resultsSchema = z.object({
  agent: agentInfoSchema.optional(),
  results: z.array(agentResultSchema).max(MAX_RESULTS_PER_REQUEST, `höchstens ${MAX_RESULTS_PER_REQUEST} Ergebnisse je Anfrage`).default([]),
});
export type ResultsInput = z.input<typeof resultsSchema>;

// ───────────────────────────── Systemdiagnose ─────────────────────────────

/** Abstand der regelmäßigen Systemdiagnose des Agenten (zusätzlich auf Anforderung). */
export const INVENTORY_INTERVAL_SECONDS = 6 * 60 * 60;

const text = (max: number) =>
  z
    .string()
    .max(10_000)
    .transform((v) => cleanAgentText(v, max));
const optText = (max: number) =>
  text(max)
    .optional()
    .transform((v) => (v ? v : undefined));
const megabytes = z.number().int().min(0).max(1e12);

/**
 * Systemdiagnose, wie der Agent sie meldet – nicht vertrauenswürdig: Längen und Anzahlen sind begrenzt, Texte werden
 * bereinigt, unbekannte Felder verworfen. Enthält nur Namen, Versionen und Zustände – keine Zugangsdaten oder Inhalte.
 */
export const inventorySchema = z.object({
  collectedAt: isoDateTime,
  hostname: text(255),
  os: z.object({ name: text(120), version: optText(40), build: optText(80), arch: text(20) }),
  uptimeSeconds: z.number().int().min(0).max(1e10).optional(),
  cpuCount: z.number().int().min(0).max(4096),
  memory: z.object({ totalMb: megabytes, freeMb: megabytes }).optional(),
  disks: z.array(z.object({ mount: text(200), totalMb: megabytes, freeMb: megabytes })).max(26),
  services: z
    .array(
      z.object({
        name: text(256),
        displayName: optText(256),
        state: z.enum(["running", "stopped", "starting", "stopping", "paused", "other"]),
        startType: z.enum(["auto", "manual", "disabled", "other"]).optional(),
      }),
    )
    .max(80),
  software: z.array(z.object({ name: text(200), version: optText(60), publisher: optText(120) })).max(80),
  /** TeamViewer auf dem Rechner (ab Agent 1.2.0): ID für die Fernwartung aus dem Ticket. */
  teamViewer: z.object({ id: z.string().regex(/^\d{6,12}$/), version: optText(40) }).optional(),
  notes: z.array(text(300)).max(10).optional(),
});
export type Inventory = z.output<typeof inventorySchema>;
