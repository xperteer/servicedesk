import type { ActorType, UserRole } from "@/generated/prisma/enums";

/** Kunden, auf die ein Benutzer zugreifen darf. */
export type OrgScope = { kind: "all" } | { kind: "restricted"; organizationIds: string[] };

export type SessionUser = {
  id: string;
  email: string;
  name: string;
  role: UserRole;
};

/**
 * Aufrufkontext jeder Service-Funktion: wer handelt, mit welchem Kundenumfang.
 * Services prüfen Berechtigungen ausschließlich über diesen Kontext – unabhängig davon,
 * ob der Aufruf aus der API, dem Worker oder (später) einem KI-Werkzeug stammt.
 */
/** Angemeldeter Ansprechpartner im Kundenportal (nur bei `actorType: "CONTACT"`). */
export type PortalContact = {
  id: string;
  organizationId: string;
  name: string;
  email: string;
  /** Sieht alle Tickets seiner Firma (sonst nur eigene). */
  seesAllCompanyTickets: boolean;
};

export type Ctx = {
  actorType: ActorType;
  user: SessionUser | null;
  /** Nur im Kundenportal: der handelnde Ansprechpartner. Sein Kundenumfang (`scope`) ist genau seine Firma. */
  contact?: PortalContact;
  scope: OrgScope;
  requestId?: string;
  ip?: string;
};

/** Kontext für Hintergrundprozesse (voller Kundenumfang, kein Benutzer). */
export function workerCtx(requestId?: string): Ctx {
  return { actorType: "WORKER", user: null, scope: { kind: "all" }, requestId };
}

/** Kontext eines Ansprechpartners im Kundenportal: ohne Mitarbeiterrechte, Kundenumfang = seine Firma. */
export function contactCtx(contact: PortalContact, meta: { requestId?: string; ip?: string } = {}): Ctx & { contact: PortalContact } {
  return { actorType: "CONTACT", user: null, contact, scope: { kind: "restricted", organizationIds: [contact.organizationId] }, ...meta };
}

export function systemCtx(): Ctx {
  return { actorType: "SYSTEM", user: null, scope: { kind: "all" } };
}
