import type { Ctx, OrgScope } from "@/lib/context";
import { ForbiddenError, NotFoundError, UnauthorizedError } from "@/lib/errors";
import type { UserRole } from "@/generated/prisma/enums";

export const PERMISSIONS = [
  "ticket.read",
  "ticket.write",
  /** Tickets in den Papierkorb verschieben und wiederherstellen. */
  "ticket.delete",
  /** Tickets aus dem Papierkorb sofort endgültig löschen (nur Administratoren). */
  "ticket.purge",
  "customer.read",
  "customer.write",
  "contract.write",
  "time.read",
  "time.write",
  /** Freigabe fremder Buchungen (eigene darf jeder mit time.write freigeben). */
  "time.approveAny",
  "time.export",
  "view.manageShared",
  "catalog.manage",
  "user.manage",
  "audit.read",
  /** Postfach-Einstellungen (Signatur, Anzeigename) und Verbindungstest. */
  "mail.manage",
  /** Lexware Office: API-Schlüssel, Ein/Aus, Verbindungstest und Kundenabgleich (nur Administratoren). */
  "lexware.manage",
  /** TeamViewer: Skript-Token, Ein/Aus, Gruppe und Verbindungstest (nur Administratoren). Fernwartung am Ticket: ticket.write. */
  "teamviewer.manage",
  /** Teams: Webhook-Adresse des Kanals, Ein/Aus und Verbindungstest (nur Administratoren, docs/TEAMS.md). */
  "teams.manage",
  /** Versionshinweise für Add-on-Lösungen: anlegen, veröffentlichen, Sichtbarkeit festlegen (nur Administratoren). Lesen im Kundenportal. */
  "releasenotes.manage",
  /** KI: Anbieter, Zugangsdaten, Preise, Budget, Kostenübersicht und die KI-Regel je Kunde (nur Administratoren). */
  "ai.manage",
  /** Wissensartikel anlegen, bearbeiten, freigeben und löschen (Lesen: ticket.read). */
  "knowledge.write",
  /** Regeln (Automationen) und geteilte Makros verwalten (nur Administratoren); persönliche Makros: ticket.write. */
  "automation.manage",
  /** Auswertung (Kennzahlen, Diagramme, CSV-Export) – immer beschränkt auf den eigenen Kundenumfang. */
  "report.read",
  /** Zufriedenheitsumfrage ein-/ausschalten, Text und Abstand festlegen (nur Administratoren). */
  "survey.manage",
  /** Monitoring: Agenten, Prüfungen, Wartungsfenster und Vorgaben pflegen (nur Administratoren; Ansehen: customer.read). */
  "monitoring.manage",
  /** MCP-Zugang: Tokens für externe KI-Assistenten anlegen und widerrufen (nur Administratoren, docs/MCP.md). */
  "apitoken.manage",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const AGENT: Permission[] = ["ticket.read", "ticket.write", "ticket.delete", "customer.read", "customer.write", "time.read", "time.write", "knowledge.write", "report.read"];

export const ROLE_PERMISSIONS: Record<UserRole, ReadonlySet<Permission>> = {
  ADMIN: new Set(PERMISSIONS),
  AGENT: new Set(AGENT),
};

export function can(ctx: Ctx, permission: Permission): boolean {
  // Ansprechpartner im Kundenportal haben keine Rechte des Arbeitsbereichs; ihre wenigen Aktionen prüft modules/portal.
  if (ctx.actorType === "CONTACT") return false;
  if (ctx.actorType !== "USER") return true; // Worker/System handeln mit vollen Rechten.
  if (!ctx.user) return false;
  return ROLE_PERMISSIONS[ctx.user.role].has(permission);
}

export function assertCan(ctx: Ctx, permission: Permission): void {
  if ((ctx.actorType === "USER" && !ctx.user) || (ctx.actorType === "CONTACT" && !ctx.contact)) throw new UnauthorizedError();
  if (!can(ctx, permission)) throw new ForbiddenError();
}

export function requireUser(ctx: Ctx) {
  if (!ctx.user) throw new UnauthorizedError();
  return ctx.user;
}

// ───────────── Kundentrennung ─────────────

export function hasOrgAccess(scope: OrgScope, organizationId: string): boolean {
  return scope.kind === "all" || scope.organizationIds.includes(organizationId);
}

/**
 * Wirft „nicht gefunden“ (nicht „verboten“), damit die Existenz fremder Kundendaten
 * nicht über Fehlermeldungen erkennbar wird.
 */
export function assertOrgAccess(ctx: Ctx, organizationId: string, what = "Eintrag"): void {
  if (!hasOrgAccess(ctx.scope, organizationId)) throw new NotFoundError(what);
}

/** Prisma-Filter für Tabellen mit Spalte `organizationId`. */
export function orgScopeWhere(ctx: Ctx): { organizationId?: { in: string[] } } {
  return ctx.scope.kind === "all" ? {} : { organizationId: { in: ctx.scope.organizationIds } };
}

/** Prisma-Filter für die Tabelle `Organization` selbst. */
export function orgIdWhere(ctx: Ctx): { id?: { in: string[] } } {
  return ctx.scope.kind === "all" ? {} : { id: { in: ctx.scope.organizationIds } };
}

/**
 * Nicht zugeordnete E-Mails gehören (noch) zu keinem Kunden. Bearbeiten darf sie deshalb nur, wer alle Kunden
 * sehen darf: Administratoren und Agenten ohne Kundenbeschränkung.
 */
export function canTriageMail(ctx: Ctx): boolean {
  return ctx.scope.kind === "all" && can(ctx, "ticket.write");
}
