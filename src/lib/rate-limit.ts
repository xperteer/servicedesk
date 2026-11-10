/**
 * Einfache Ratenbegrenzung im Arbeitsspeicher (gleitendes Fenster je Schlüssel, z. B. je IP-Adresse).
 *
 * Gedacht für die Anmeldung im Kundenportal: Die Web-Anwendung läuft als ein Prozess, ein gemeinsamer Speicher ist
 * daher nicht nötig. Nach einem Neustart beginnt die Zählung neu – für den Zweck (Durchprobieren und Last bremsen) genügt das.
 */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    /** Obergrenze der gemerkten Schlüssel – schützt den Speicher bei sehr vielen verschiedenen Adressen. */
    private readonly maxKeys = 10_000,
  ) {}

  /** Zählt einen Versuch; false, wenn die Grenze im Fenster bereits erreicht ist (der Versuch zählt dann nicht). */
  take(key: string, now = Date.now()): boolean {
    const since = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((t) => t > since);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.delete(key); // neu einfügen: Die Map bleibt nach letzter Nutzung sortiert.
    this.hits.set(key, recent);
    if (this.hits.size > this.maxKeys) {
      const oldest = this.hits.keys().next().value;
      if (oldest !== undefined) this.hits.delete(oldest);
    }
    return true;
  }

  /** Ist die Grenze für den Schlüssel erreicht? Zählt nicht. */
  limited(key: string, now = Date.now()): boolean {
    const since = now - this.windowMs;
    return (this.hits.get(key) ?? []).filter((t) => t > since).length >= this.limit;
  }

  /** Nur für Tests. */
  reset(): void {
    this.hits.clear();
  }
}
