/**
 * Direktverbindungen (docs/TEAMVIEWER.md) als reine Funktionen: Zuordnung zum Kunden und Vorschlag eines Tickets.
 * Eine Direktverbindung ist eine Fernwartung ohne Servicefall des ServiceDesk – etwa über die TeamViewer-ID eines
 * Kundenservers. Gebucht wird nie automatisch; der ServiceDesk schlägt nur vor.
 */

export type MatchedBy = "AGENT" | "DEVICE" | "GROUP" | "MANUAL";

/** Rechtsformen und Füllwörter, die beim Vergleich von Gruppen- und Kundennamen nicht zählen. */
const NOISE = new Set(["gmbh", "mbh", "ag", "kg", "kgaa", "ug", "co", "ohg", "gbr", "ek", "e", "k", "se", "ltd", "inc", "und", "the"]);

/** „Bodenjäger GmbH & Co. KG“ → „bodenjäger“ – für den Vergleich von TeamViewer-Gruppe und Kundenname. */
export function normalizeName(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter((w) => w && !NOISE.has(w))
    .join(" ");
}

export type MatchInput = {
  /** Gerät früher von einem Mitarbeiter einem Kunden zugeordnet. */
  deviceOrganizationId: string | null;
  /** TeamViewer-ID des Geräts (aus der Computerliste); ersatzweise ein Gerätename, der nur aus Ziffern besteht. */
  remoteControlId: string | null;
  deviceName: string | null;
  groupName: string | null;
  /** TeamViewer-ID → Kunde, vom Monitoring-Agenten gemeldet (aktive Agenten). */
  agentIds: ReadonlyMap<string, string>;
  organizations: readonly { id: string; name: string }[];
};

/** Kunde zu einer Verbindung: zugeordnetes Gerät → TeamViewer-ID des Agenten → Gruppenname = Kundenname. */
export function matchOrganization(input: MatchInput): { organizationId: string; matchedBy: MatchedBy } | null {
  if (input.deviceOrganizationId) return { organizationId: input.deviceOrganizationId, matchedBy: "DEVICE" };
  const typedId = input.deviceName?.replace(/[\s-]/g, "");
  const ids = [input.remoteControlId, typedId && /^\d{6,12}$/.test(typedId) ? typedId : null].filter((v): v is string => Boolean(v));
  for (const id of ids) {
    const org = input.agentIds.get(id);
    if (org) return { organizationId: org, matchedBy: "AGENT" };
  }
  if (input.groupName) {
    const group = normalizeName(input.groupName);
    if (group.length >= 3) {
      const hits = input.organizations.filter((o) => normalizeName(o.name) === group);
      // Nur eindeutige Treffer – bei zwei gleichnamigen Kunden entscheidet der Mitarbeiter.
      if (hits.length === 1) return { organizationId: hits[0]!.id, matchedBy: "GROUP" };
    }
  }
  return null;
}

export type TicketCandidate = {
  id: string;
  status: string;
  assigneeId: string | null;
  createdAt: Date;
  updatedAt: Date;
  solvedAt: Date | null;
};

const DAY = 24 * 60 * 60_000;

/** Kommt das Ticket für die Verbindung in Frage? Es bestand zur Zeit der Verbindung und war nicht schon länger gelöst. */
export function ticketFits(t: TicketCandidate, conn: { startedAt: Date; endedAt: Date }): boolean {
  if (t.createdAt.getTime() > conn.endedAt.getTime() + 60 * 60_000) return false;
  if (t.solvedAt && t.solvedAt.getTime() < conn.startedAt.getTime() - DAY) return false;
  return true;
}

/**
 * Bestes Ticket für den Vorschlag: zugewiesen an den Mitarbeiter, um die Zeit der Verbindung bearbeitet, noch offen.
 * null, wenn nichts passt oder mehrere gleich gut passen (dann entscheidet der Mitarbeiter).
 */
export function pickTicket(candidates: readonly TicketCandidate[], conn: { userId: string | null; startedAt: Date; endedAt: Date }): string | null {
  const scored = candidates
    .filter((t) => ticketFits(t, conn))
    .map((t) => {
      let score = 0;
      if (conn.userId && t.assigneeId === conn.userId) score += 2;
      if (t.updatedAt.getTime() >= conn.startedAt.getTime() - 2 * DAY && t.updatedAt.getTime() <= conn.endedAt.getTime() + 2 * DAY) score += 2;
      if (t.status !== "SOLVED" && t.status !== "CLOSED") score += 1;
      return { id: t.id, score, updatedAt: t.updatedAt.getTime() };
    })
    .sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt);
  const best = scored[0];
  if (!best || best.score < 2) return null;
  if (scored[1] && scored[1].score === best.score && best.score < 4) return null;
  return best.id;
}

/** Minuten einer beendeten Verbindung (aufgerundet, mindestens 1). */
export function connectionMinutes(start: Date, end: Date): number {
  return Math.max(1, Math.ceil((end.getTime() - start.getTime()) / 60_000));
}

/** Schlüssel des Geräts für die gemerkte Zuordnung: Geräte-ID, sonst der Gerätename. */
export function deviceKey(deviceId: string | null, deviceName: string | null): string | null {
  if (deviceId) return deviceId;
  const name = deviceName?.trim().toLowerCase();
  return name ? `name:${name.slice(0, 180)}` : null;
}

/** Tätigkeit für die Zeitbuchung. */
export function bookingDescription(conn: { deviceName: string | null; groupName: string | null }, ticketNumber: number): string {
  const target = conn.deviceName ?? conn.groupName;
  return `Fernwartung (TeamViewer${target ? `, ${target}` : ""}) zu #${ticketNumber}`;
}
