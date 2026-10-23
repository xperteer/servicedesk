import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Zugang zur Zufriedenheitsumfrage per Link (docs/AUSWERTUNG.md, Abschnitt „Zufriedenheitsumfrage“).
 *
 * Aufbau: `<Umfrage-ID>.<Ablauf in Sekunden, Basis 36>.<Signatur>` – die Signatur ist HMAC-SHA256 über Version, ID und
 * Ablauf mit dem zufälligen Schlüssel aus `SurveySettings.tokenSecret` (Base64url, ungekürzt). Das Token wird nirgends
 * gespeichert: Der Versand setzt es erst beim Senden in die E-Mail ein; geprüft wird es durch erneutes Signieren.
 * Wer weder die E-Mail noch den Schlüssel hat, kann keinen gültigen Link bilden – auch nicht für eine bekannte ID.
 *
 * Reine Funktionen ohne Datenbank – vollständig in `survey.test.ts` getestet.
 */

const VERSION = "1";
const ID_PATTERN = /^[a-z0-9]{8,40}$/;
const EXP_PATTERN = /^[0-9a-z]{1,10}$/;
const SIG_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** Längstes gültiges Token (ID 40 + Ablauf 10 + Signatur 43 + Punkte) – längere Eingaben werden gar nicht erst zerlegt. */
const MAX_TOKEN_LENGTH = 100;

function signature(secret: string, surveyId: string, expSeconds: string): string {
  return createHmac("sha256", secret).update(`csat:${VERSION}:${surveyId}:${expSeconds}`).digest("base64url");
}

/** Bildet das Token einer Umfrage. `expiresAt` wird auf ganze Sekunden abgerundet. */
export function signSurveyToken(secret: string, surveyId: string, expiresAt: Date): string {
  if (!ID_PATTERN.test(surveyId)) throw new Error("Ungültige Kennung der Umfrage.");
  const exp = Math.floor(expiresAt.getTime() / 1000).toString(36);
  return `${surveyId}.${exp}.${signature(secret, surveyId, exp)}`;
}

export type SurveyTokenCheck =
  | { ok: true; surveyId: string; expiresAt: Date }
  /** Signatur stimmt, aber der Link ist abgelaufen – die Seite nennt das, ohne etwas zu verraten oder zu ändern. */
  | { ok: false; reason: "expired"; surveyId: string; expiresAt: Date }
  | { ok: false; reason: "invalid" };

/** Prüft ein Token (Form, Signatur in konstanter Zeit, Ablauf). Fehlerhafte Eingaben ergeben nur „invalid“. */
export function verifySurveyToken(secret: string, token: string, now: Date = new Date()): SurveyTokenCheck {
  if (typeof token !== "string" || token.length > MAX_TOKEN_LENGTH) return { ok: false, reason: "invalid" };
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, reason: "invalid" };
  const [surveyId, exp, sig] = parts as [string, string, string];
  if (!ID_PATTERN.test(surveyId) || !EXP_PATTERN.test(exp) || !SIG_PATTERN.test(sig)) return { ok: false, reason: "invalid" };
  const expected = Buffer.from(signature(secret, surveyId, exp));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return { ok: false, reason: "invalid" };
  const expiresAt = new Date(parseInt(exp, 36) * 1000);
  if (!Number.isFinite(expiresAt.getTime())) return { ok: false, reason: "invalid" };
  if (now.getTime() >= expiresAt.getTime()) return { ok: false, reason: "expired", surveyId, expiresAt };
  return { ok: true, surveyId, expiresAt };
}
