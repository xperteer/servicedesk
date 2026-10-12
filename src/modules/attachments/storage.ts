import { createReadStream } from "node:fs";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { env } from "@/lib/env";

/**
 * Abstraktion der Dateiablage. Phase 1 speichert lokal (Docker-Volume);
 * ein Azure-Blob-Adapter kann dieselbe Schnittstelle implementieren.
 */
export interface FileStorage {
  put(key: string, data: Buffer): Promise<void>;
  stream(key: string): Promise<ReadableStream<Uint8Array>>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

export class LocalFileStorage implements FileStorage {
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = path.resolve(baseDir);
  }

  /** Schlüssel dürfen das Basisverzeichnis nicht verlassen. */
  private resolve(key: string): string {
    if (!/^[A-Za-z0-9_\-/]+$/.test(key) || key.includes("//")) throw new Error("Ungültiger Speicherschlüssel");
    const full = path.resolve(this.baseDir, key);
    if (!full.startsWith(this.baseDir + path.sep)) throw new Error("Ungültiger Speicherschlüssel");
    return full;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const full = this.resolve(key);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, data, { flag: "wx", mode: 0o600 });
  }

  async stream(key: string): Promise<ReadableStream<Uint8Array>> {
    const full = this.resolve(key);
    await stat(full);
    return Readable.toWeb(createReadStream(full)) as unknown as ReadableStream<Uint8Array>;
  }

  async delete(key: string): Promise<void> {
    await rm(this.resolve(key), { force: true });
  }

  async exists(key: string): Promise<boolean> {
    try {
      await stat(this.resolve(key));
      return true;
    } catch {
      return false;
    }
  }
}

let instance: FileStorage | undefined;

export function storage(): FileStorage {
  instance ??= new LocalFileStorage(env().STORAGE_DIR);
  return instance;
}

/** Nur für Tests. */
export function setStorage(next: FileStorage | undefined): void {
  instance = next;
}
