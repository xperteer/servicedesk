/** Kandidat für eine @Erwähnung (Mitarbeiter mit Zugriff auf den Kunden des Tickets). */
export type MentionCandidateLike = { id: string; name: string; email: string };

/** Treffer für die Eingabe nach „@“: Name oder E-Mail-Adresse beginnt bzw. enthält den Text; höchstens acht. */
export function filterMentionCandidates<T extends MentionCandidateLike>(candidates: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return candidates.slice(0, 8);
  const starts = candidates.filter((c) => c.name.toLowerCase().split(/\s+/).some((part) => part.startsWith(q)) || c.email.toLowerCase().startsWith(q));
  const contains = candidates.filter((c) => !starts.includes(c) && (c.name.toLowerCase().includes(q) || c.email.toLowerCase().includes(q)));
  return [...starts, ...contains].slice(0, 8);
}
