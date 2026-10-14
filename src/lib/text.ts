/**
 * Ersetzt unpaarige Surrogate durch U+FFFD. PostgreSQL lehnt sie in JSON-Spalten ab (in Textspalten ersetzt sie der
 * Datenbanktreiber stillschweigend). Nach jedem Kürzen mit `slice` anwenden, wenn der Text in einer JSON-Spalte
 * landen kann – das Kürzen kann ein Zeichenpaar (z. B. ein Emoji) in der Mitte trennen.
 *
 * Bewusst ohne Abhängigkeiten: wird auch von Modulen verwendet, die im Browser landen (Eingabeschemata).
 */
export function wellFormed(text: string): string {
  return text.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "�");
}
