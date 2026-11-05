import type { TicketPriority, TicketStatus } from "@/generated/prisma/enums";
import { escapeHtml } from "@/lib/html";
import { PRIORITY_LABEL, STATUS_LABEL } from "@/lib/labels";
import type { RuleTicket } from "./evaluate";
import type { RuleAction } from "./schemas";

/**
 * Reine Planung der Feldänderungen einer Regel: Aus den Aktionen und dem Ticket entsteht genau ein Änderungssatz für
 * `updateTicket`/`systemUpdateTicket` – und je Aktion ein lesbares Ergebnis („ausgeführt“, „keine Änderung nötig“,
 * „übersprungen: …“). Dieselbe Planung zeigt „Testen“ an, ohne etwas zu ändern.
 */

export type StepOutcome = "apply" | "noop" | "skip";
export type PlannedStep = { type: RuleAction["type"]; outcome: StepOutcome; detail: string };

/** Höchstzahl der Tags eines Tickets (wie `updateTicketSchema`). */
export const MAX_TICKET_TAGS = 20;

export type FieldPatch = { priority?: TicketPriority; categoryId?: string | null; tags?: string[]; assigneeId?: string | null; status?: TicketStatus };

export type AssigneeChoice =
  /** Ermittelter Bearbeiter (null = Zuweisung entfernen). */
  | { userId: string | null; name: string | null }
  /** Kein geeigneter Mitarbeiter (z. B. alle deaktiviert, keiner mit Zugriff auf den Kunden). */
  | { unavailable: string };

export function planFieldChanges(
  actions: readonly RuleAction[],
  ticket: Pick<RuleTicket, "priority" | "categoryId" | "tags" | "assigneeId" | "status">,
  options: { assignee?: AssigneeChoice; allowAutoSolve: boolean; categoryName?: (id: string) => string | null },
): { patch: FieldPatch; steps: PlannedStep[] } {
  const patch: FieldPatch = {};
  const steps: PlannedStep[] = [];
  const tags = new Set(ticket.tags);
  let tagsTouched = false;

  for (const action of actions) {
    switch (action.type) {
      case "SET_PRIORITY":
        if (action.priority === ticket.priority) steps.push({ type: action.type, outcome: "noop", detail: `Priorität ist bereits „${PRIORITY_LABEL[action.priority]}“` });
        else {
          patch.priority = action.priority;
          steps.push({ type: action.type, outcome: "apply", detail: `Priorität: ${PRIORITY_LABEL[ticket.priority]} → ${PRIORITY_LABEL[action.priority]}` });
        }
        break;
      case "SET_CATEGORY": {
        const name = action.categoryId ? (options.categoryName?.(action.categoryId) ?? null) : null;
        if (action.categoryId && !name) steps.push({ type: action.type, outcome: "skip", detail: "Die Kategorie gibt es nicht mehr" });
        else if (action.categoryId === ticket.categoryId) steps.push({ type: action.type, outcome: "noop", detail: "Kategorie ist bereits gesetzt" });
        else {
          patch.categoryId = action.categoryId;
          steps.push({ type: action.type, outcome: "apply", detail: action.categoryId ? `Kategorie „${name}“` : "Kategorie entfernt" });
        }
        break;
      }
      case "ADD_TAGS": {
        const added = action.tags.filter((t) => !tags.has(t));
        if (added.length === 0) steps.push({ type: action.type, outcome: "noop", detail: "Tags sind bereits vorhanden" });
        else if (tags.size + added.length > MAX_TICKET_TAGS) steps.push({ type: action.type, outcome: "skip", detail: `Höchstens ${MAX_TICKET_TAGS} Tags je Ticket` });
        else {
          added.forEach((t) => tags.add(t));
          tagsTouched = true;
          steps.push({ type: action.type, outcome: "apply", detail: `Tags hinzugefügt: ${added.join(", ")}` });
        }
        break;
      }
      case "REMOVE_TAGS": {
        const removed = action.tags.filter((t) => tags.has(t));
        if (removed.length === 0) steps.push({ type: action.type, outcome: "noop", detail: "Tags sind nicht vorhanden" });
        else {
          removed.forEach((t) => tags.delete(t));
          tagsTouched = true;
          steps.push({ type: action.type, outcome: "apply", detail: `Tags entfernt: ${removed.join(", ")}` });
        }
        break;
      }
      case "ASSIGN": {
        const choice = options.assignee;
        if (!choice) steps.push({ type: action.type, outcome: "skip", detail: "Bearbeiter nicht ermittelt" });
        else if ("unavailable" in choice) steps.push({ type: action.type, outcome: "skip", detail: choice.unavailable });
        else if (choice.userId === ticket.assigneeId) steps.push({ type: action.type, outcome: "noop", detail: choice.userId ? `Bereits ${choice.name} zugewiesen` : "Ticket hat keinen Bearbeiter" });
        else {
          patch.assigneeId = choice.userId;
          steps.push({ type: action.type, outcome: "apply", detail: choice.userId ? `Zugewiesen an ${choice.name}` : "Zuweisung entfernt" });
        }
        break;
      }
      case "SET_STATUS": {
        // Zweite Sicherung neben dem Schema: „Neu“ setzt eine Regel nie; „Gelöst“ und „Geschlossen“ nur mit Freigabe.
        const status = action.status as TicketStatus;
        if (status === "NEW") steps.push({ type: action.type, outcome: "skip", detail: "Diesen Status setzt eine Regel nie" });
        else if (status === "SOLVED" && !options.allowAutoSolve) steps.push({ type: action.type, outcome: "skip", detail: "„Gelöst“ ist für diese Regel nicht freigegeben" });
        else if (status === "CLOSED" && !options.allowAutoSolve) steps.push({ type: action.type, outcome: "skip", detail: "„Geschlossen“ ist für diese Regel nicht freigegeben" });
        else if (status === ticket.status) steps.push({ type: action.type, outcome: "noop", detail: `Status ist bereits „${STATUS_LABEL[status]}“` });
        else {
          patch.status = status;
          steps.push({ type: action.type, outcome: "apply", detail: `Status: ${STATUS_LABEL[ticket.status]} → ${STATUS_LABEL[status]}` });
        }
        break;
      }
      default:
        // Notiz, Benachrichtigung, E-Mail: plant die Ausführung (engine.ts).
        break;
    }
  }
  if (tagsTouched) patch.tags = [...tags];
  return { patch, steps };
}

/** Reihum: der nächste nach dem zuletzt zugewiesenen (in stabiler Reihenfolge); unbekannt oder ohne Vorgänger: der erste. */
export function pickRoundRobin(candidates: readonly string[], lastUserId: string | null): string | null {
  if (candidates.length === 0) return null;
  const index = lastUserId ? candidates.indexOf(lastUserId) : -1;
  return candidates[(index + 1) % candidates.length]!;
}

/** Gleichmäßig: wer die wenigsten offenen Tickets hat; bei Gleichstand reihum nach dem zuletzt zugewiesenen. */
export function pickLeastOpen(candidates: readonly string[], openCounts: ReadonlyMap<string, number>, lastUserId: string | null): string | null {
  if (candidates.length === 0) return null;
  const min = Math.min(...candidates.map((id) => openCounts.get(id) ?? 0));
  const tied = new Set(candidates.filter((id) => (openCounts.get(id) ?? 0) === min));
  const start = lastUserId ? candidates.indexOf(lastUserId) : -1;
  for (let step = 1; step <= candidates.length; step++) {
    const id = candidates[(start + step + candidates.length) % candidates.length]!;
    if (tied.has(id)) return id;
  }
  return null;
}

/** Werte der Platzhalter `{{ticket.number}}`, `{{ticket.subject}}`, `{{contact.name}}`, `{{agent.name}}`. */
export type PlaceholderValues = { ticketReference: string; ticketSubject: string; contactName: string | null; agentName: string | null };

const PLACEHOLDER = /\{\{\s*(ticket\.number|ticket\.subject|contact\.name|agent\.name)\s*\}\}/g;

function placeholderMap(values: PlaceholderValues): Record<string, string> {
  return { "ticket.number": values.ticketReference, "ticket.subject": values.ticketSubject, "contact.name": values.contactName ?? "", "agent.name": values.agentName ?? "" };
}

/** Setzt Platzhalter in HTML ein – Werte maskiert (ein Betreff kann kein Markup einschleusen). Unbekannte bleiben stehen. */
export function renderPlaceholdersHtml(html: string, values: PlaceholderValues): string {
  const map = placeholderMap(values);
  return html.replace(PLACEHOLDER, (_m, key: string) => escapeHtml(map[key] ?? ""));
}

/** Dasselbe für reinen Text (Benachrichtigungen). */
export function renderPlaceholdersText(text: string, values: PlaceholderValues): string {
  const map = placeholderMap(values);
  return text.replace(PLACEHOLDER, (_m, key: string) => map[key] ?? "");
}
