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
export type Ctx = {
  actorType: ActorType;
  user: SessionUser | null;
  scope: OrgScope;
  requestId?: string;
  ip?: string;
};

/** Kontext für Hintergrundprozesse (voller Kundenumfang, kein Benutzer). */
export function workerCtx(requestId?: string): Ctx {
  return { actorType: "WORKER", user: null, scope: { kind: "all" }, requestId };
}

export function systemCtx(): Ctx {
  return { actorType: "SYSTEM", user: null, scope: { kind: "all" } };
}
