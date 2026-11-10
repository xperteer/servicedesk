import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { env } from "@/lib/env";

/**
 * Dateien des Monitoring-Agenten, die der ServiceDesk selbst ausliefert (Download in der Verwaltung, persönlicher
 * Download-Link für Kunden, automatische Aktualisierung). Sie werden beim Bau des Images erzeugt (agent/build.sh)
 * und liegen mit `manifest.json` (Version, Größe, SHA-256) in AGENT_DIST_DIR. Fehlt das Verzeichnis (z. B. in der
 * Entwicklung), gibt es weder Download noch Aktualisierung.
 */

const manifestSchema = z.object({
  version: z.string().regex(/^\d{1,5}\.\d{1,5}\.\d{1,5}$/),
  files: z.record(z.string().regex(/^xperteer-agent[A-Za-z0-9._-]{0,60}$/), z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/), size: z.number().int().positive().max(64 << 20) })),
});
export type AgentManifest = z.infer<typeof manifestSchema>;

/** Datei je System, wie es der Agent meldet („windows/amd64“). */
const FILE_BY_OS: Record<string, string> = {
  "windows/amd64": "xperteer-agent.exe",
  "linux/amd64": "xperteer-agent-linux-amd64",
  "linux/arm64": "xperteer-agent-linux-arm64",
};
export const WINDOWS_AGENT_FILE = "xperteer-agent.exe";
export const LINUX_AGENT_FILE = "xperteer-agent-linux-amd64";

const CACHE_MS = 60_000;
let cached: { at: number; dir: string; manifest: AgentManifest | null } | null = null;

function distDir(): string {
  return path.resolve(env().AGENT_DIST_DIR);
}

/** Manifest der ausgelieferten Agent-Dateien; `null`, wenn keine vorhanden sind. Kurz zwischengespeichert. */
export async function loadAgentManifest(now = Date.now()): Promise<AgentManifest | null> {
  const dir = distDir();
  if (cached && cached.dir === dir && now - cached.at < CACHE_MS) return cached.manifest;
  let manifest: AgentManifest | null = null;
  try {
    const parsed = manifestSchema.safeParse(JSON.parse(await readFile(path.join(dir, "manifest.json"), "utf8")));
    manifest = parsed.success ? parsed.data : null;
  } catch {
    manifest = null;
  }
  cached = { at: now, dir, manifest };
  return manifest;
}

/** Nur für Tests: Zwischenspeicher leeren. */
export function resetAgentManifestCache(): void {
  cached = null;
}

export type AgentUpdateOffer = { version: string; path: string; sha256: string; size: number };

/** Aktuelle Datei für das vom Agenten gemeldete System – Grundlage der automatischen Aktualisierung. */
export function updateOfferFor(manifest: AgentManifest | null, os: string | null | undefined): AgentUpdateOffer | null {
  const name = os ? FILE_BY_OS[os.trim().toLowerCase()] : undefined;
  const file = name ? manifest?.files[name] : undefined;
  if (!manifest || !name || !file) return null;
  return { version: manifest.version, path: `download/${name}`, sha256: file.sha256, size: file.size };
}

/** Ist `offered` eine höhere Version als `current`? Unbekannte Angaben (z. B. „dev“) gelten nie als veraltet. */
export function isNewerVersion(current: string | null | undefined, offered: string): boolean {
  const parse = (v: string) => /^(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/.exec(v.trim())?.slice(1).map(Number);
  const c = current ? parse(current) : undefined;
  const o = parse(offered);
  if (!c || !o) return false;
  for (let i = 0; i < 3; i++) if (o[i] !== c[i]) return o[i]! > c[i]!;
  return false;
}

// ───────────────────────────── Persönlicher Download ─────────────────────────────

const CODE = "[A-Z2-9]{4}(?:-[A-Z2-9]{4}){2,3}";
const HOST = "[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+";
const PERSONAL = new RegExp(`^xperteer-agent--(${HOST})--(${CODE})\\.exe$`);

/**
 * Dateiname mit eingebetteter Einrichtung: „xperteer-agent--<Server>--<Schlüssel>.exe“. Der Agent liest beides beim
 * Doppelklick aus seinem Namen. Nur möglich, wenn der ServiceDesk unter https auf dem Standardport erreichbar ist.
 */
export function personalAgentFileName(server: string, code: string): string | null {
  let url: URL;
  try {
    url = new URL(server);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port || url.pathname.replace(/\/+$/, "") !== "") return null;
  const name = `xperteer-agent--${url.hostname.toLowerCase()}--${code.toUpperCase()}.exe`;
  return PERSONAL.test(name) && name.length <= 200 ? name : null;
}

/**
 * Löst den Namen aus der Download-Adresse auf: eine Datei aus dem Manifest oder der persönliche Name (dann die
 * Windows-Datei). Der eingebettete Schlüssel wird hier bewusst nicht geprüft – die Antwort verrät so nichts über ihn.
 */
export function resolveAgentDownload(manifest: AgentManifest | null, requested: string): { file: string; downloadName: string } | null {
  if (!manifest || requested.length > 200) return null;
  if (Object.hasOwn(manifest.files, requested)) return { file: requested, downloadName: requested };
  if (PERSONAL.test(requested) && Object.hasOwn(manifest.files, WINDOWS_AGENT_FILE)) return { file: WINDOWS_AGENT_FILE, downloadName: requested };
  return null;
}

/** Inhalt einer Datei aus dem Manifest (der Name stammt aus dem Manifest, nie direkt aus der Anfrage). */
export async function readAgentFile(manifest: AgentManifest, file: string): Promise<Buffer | null> {
  if (!Object.hasOwn(manifest.files, file)) return null;
  try {
    const data = await readFile(path.join(distDir(), file));
    return data.length === manifest.files[file]!.size ? data : null;
  } catch {
    return null;
  }
}
