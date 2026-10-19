import type { NextRequest } from "next/server";
import { readFormDataLimited } from "@/lib/api";
import { env } from "@/lib/env";
import { ValidationError } from "@/lib/errors";
import { MAX_PORTAL_FILES } from "./schemas";
import type { UploadedFile } from "./service";

/**
 * Liest ein Formular des Portals (multipart/form-data): Textfelder und bis zu MAX_PORTAL_FILES Dateien im Feld „files“.
 * Grenze für die ganze Anfrage: MAX_UPLOAD_MB plus 1 MB für Text und Kodierung – durchgesetzt beim Lesen des Datenstroms.
 */
export async function readPortalForm(req: NextRequest): Promise<{ fields: Record<string, string>; files: UploadedFile[] }> {
  const form = await readFormDataLimited(req, (env().MAX_UPLOAD_MB + 1) * 1024 * 1024);
  const fields: Record<string, string> = {};
  const files: UploadedFile[] = [];
  for (const [key, value] of form.entries()) {
    if (typeof value === "string") {
      if (key !== "files") fields[key] = value;
      continue;
    }
    if (key !== "files") continue;
    if (files.length >= MAX_PORTAL_FILES) throw new ValidationError(`Höchstens ${MAX_PORTAL_FILES} Dateien je Nachricht.`);
    files.push({ name: value.name || "datei", data: Buffer.from(await value.arrayBuffer()) });
  }
  return { fields, files };
}
