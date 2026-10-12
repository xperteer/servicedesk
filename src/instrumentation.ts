/**
 * Wird beim Start des Servers einmal ausgeführt: prüft die Konfiguration sofort.
 * Bei einer Fehlkonfiguration (z. B. Entwicklungs-Anmeldung in Produktion, fehlende
 * Entra-ID-Daten) beendet sich der Prozess mit einer klaren Meldung, statt Anfragen
 * mit Fehlern zu beantworten.
 *
 * Der Node.js-spezifische Teil liegt in einer eigenen Datei, damit er nicht für
 * andere Laufzeiten mitübersetzt wird.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { checkConfigurationOrExit } = await import("./instrumentation-node");
    checkConfigurationOrExit();
  }
}
