import { api, readFormDataLimited } from "@/lib/api";
import { AppError, ValidationError } from "@/lib/errors";
import { MAX_LOGO_BYTES } from "@/modules/logos/image";
import { getOrganizationLogoFile, removeOrganizationLogo, uploadOrganizationLogo } from "@/modules/logos/service";

type P = { id: string };

/**
 * Liefert das Logo eines Kunden aus – nur aus der eigenen Dateiablage, nie von der Website des Kunden. Der Typ steht
 * fest (aus dem Inhalt ermittelt); `nosniff` und eine CSP ohne jede Quelle verhindern, dass der Browser die Datei
 * anders deutet. Die Adresse enthält die Prüfsumme (`?v=`), daher darf der Browser sie zwischenspeichern.
 */
export const GET = api<P>({ permission: "customer.read" }, async ({ req, ctx, params }) => {
  const logo = await getOrganizationLogoFile(ctx, params.id);
  const etag = `"${logo.sha256.slice(0, 32)}"`;
  const headers: Record<string, string> = {
    "content-type": logo.mimeType,
    "content-disposition": "inline; filename=\"logo\"",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
    "cross-origin-resource-policy": "same-origin",
    etag,
    // Privat (nur im Browser des angemeldeten Benutzers); eine neue Datei bekommt eine neue Adresse.
    "cache-control": req.nextUrl.searchParams.get("v") === logo.sha256.slice(0, 16) ? "private, max-age=604800, immutable" : "private, no-cache",
  };
  if (req.headers.get("if-none-match") === etag) {
    await logo.stream.cancel().catch(() => undefined);
    return new Response(null, { status: 304, headers });
  }
  return new Response(logo.stream, { headers: { ...headers, "content-length": String(logo.sizeBytes) } });
});

/** „Logo hochladen“: multipart/form-data mit dem Feld `file` (PNG, JPEG, GIF, WebP oder ICO, höchstens 256 KB). */
export const POST = api<P>({ permission: "customer.write" }, async ({ req, ctx, params }) => {
  const tooLarge = () => new AppError("too_large", `Das Logo darf höchstens ${MAX_LOGO_BYTES / 1024} KB groß sein.`, 413);
  // Harte Obergrenze schon beim Lesen (Datei plus Formularrahmen).
  const form = await readFormDataLimited(req, MAX_LOGO_BYTES + 64 * 1024).catch((err: unknown) => {
    throw err instanceof AppError && err.code === "too_large" ? tooLarge() : err;
  });
  const file = form.get("file");
  if (!(file instanceof File)) throw new ValidationError("Das Feld „file“ ist erforderlich.");
  if (file.size > MAX_LOGO_BYTES) throw tooLarge();
  return uploadOrganizationLogo(ctx, params.id, Buffer.from(await file.arrayBuffer()));
});

/** „Logo entfernen“: danach keine automatische Suche mehr, bis jemand „Logo neu suchen“ wählt. */
export const DELETE = api<P>({ permission: "customer.write" }, ({ ctx, params }) => removeOrganizationLogo(ctx, params.id));
