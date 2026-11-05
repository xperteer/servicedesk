import { describe, expect, it } from "vitest";
import { auditActionLabel, describeAuditEntry } from "@/lib/audit-text";
import { addWorkdays, containsAny, domainMatches, evaluateConditions, FALLBACK_BUSINESS_HOURS, isWithinBusinessHours, timeTriggerState, type RuleTicket } from "./evaluate";
import { runEventRules } from "./engine";
import { describeAction, describeCondition, describeTimeTrigger } from "./labels";
import { pickLeastOpen, pickRoundRobin, planFieldChanges, renderPlaceholdersHtml, renderPlaceholdersText } from "./plan";
import { macroActionsSchema, ruleIssues, ruleSchema, type Condition, type Conditions, type RuleAction } from "./schemas";

const at = (iso: string) => new Date(iso);

function ticket(overrides: Partial<RuleTicket> = {}): RuleTicket {
  return {
    id: "t1",
    number: 1042,
    subject: "Lieferscheindruck verschoben",
    description: "Seit dem Update ist das Layout verschoben.",
    status: "OPEN",
    priority: "NORMAL",
    channel: "EMAIL",
    organizationId: "orgA",
    organizationName: "Alpha",
    isVip: false,
    contact: { id: "c1", name: "Anna Albrecht", email: "anna@alpha.example", isActive: true },
    categoryId: null,
    tags: ["drucker"],
    assigneeId: null,
    assigneeName: null,
    contract: { id: "k1", slaPolicyId: "sla-premium" },
    businessHours: FALLBACK_BUSINESS_HOURS,
    statusChangedAt: at("2026-10-19T08:00:00Z"),
    lastCustomerMessageAt: at("2026-10-19T07:00:00Z"),
    lastAgentReplyAt: at("2026-10-19T08:00:00Z"),
    updatedAt: at("2026-10-19T08:00:00Z"),
    createdAt: at("2026-10-19T07:00:00Z"),
    followUpAt: null,
    firstResponseDueAt: null,
    firstRespondedAt: null,
    resolutionDueAt: null,
    slaPausedAt: null,
    deletedAt: null,
    mergedIntoId: null,
    ...overrides,
  };
}

const NOW = at("2026-10-21T10:00:00Z"); // Mittwoch, 12:00 Uhr in Berlin
const evaluate = (conditions: Partial<Conditions>, t = ticket(), text = t.description, now = NOW) => evaluateConditions({ all: [], any: [], ...conditions }, { ticket: t, text, now });

describe("Regeln: Bedingungen", () => {
  it("vergleicht Betreff und Text ohne Rücksicht auf Groß- und Kleinschreibung und mit Wortlisten", () => {
    expect(containsAny("Bei uns STEHT das System – System  steht komplett", ["system steht"])).toBe(true);
    expect(containsAny("Produktionsstillstand seit 8 Uhr", ["System steht", "produktionsstillstand"])).toBe(true);
    expect(containsAny("Alles läuft", ["System steht"])).toBe(false);
    const t = ticket({ subject: "Dringend: SYSTEM STEHT" });
    expect(evaluate({ all: [{ field: "subject", op: "contains_any", values: ["System steht", "Produktionsstillstand"] }] }, t).matched).toBe(true);
    expect(evaluate({ all: [{ field: "subject", op: "contains_none", values: ["system steht"] }] }, t).matched).toBe(false);
    expect(evaluate({ all: [{ field: "text", op: "contains_any", values: ["layout"] }] }).matched).toBe(true);
    expect(evaluate({ all: [{ field: "text", op: "contains_any", values: ["layout"] }] }, ticket(), "Kundennachricht ohne das Wort").matched).toBe(false);
  });

  it("verknüpft „alle“ mit UND und „mindestens eine“ mit ODER", () => {
    const urgent: Condition = { field: "priority", op: "in", values: ["URGENT"] };
    const email: Condition = { field: "channel", op: "in", values: ["EMAIL"] };
    const open: Condition = { field: "status", op: "in", values: ["OPEN"] };
    expect(evaluate({ all: [email, open] }).matched).toBe(true);
    expect(evaluate({ all: [email, urgent] }).matched).toBe(false);
    expect(evaluate({ any: [urgent, email] }).matched).toBe(true);
    expect(evaluate({ any: [urgent] }).matched).toBe(false);
    expect(evaluate({ all: [email], any: [urgent, open] }).matched).toBe(true);
    // Ohne Bedingungen trifft die Regel immer zu.
    expect(evaluate({}).matched).toBe(true);
    const detail = evaluate({ all: [email, urgent] }).results;
    expect(detail.map((r) => r.matched)).toEqual([true, false]);
  });

  it("prüft Kunde, Kontaktadresse und Domain, Kategorie, Tags, Bearbeiter, Vertrag und VIP", () => {
    expect(domainMatches("anna@Alpha.example", ["alpha.example"])).toBe(true);
    expect(domainMatches("anna@werk.alpha.example", ["@alpha.example"])).toBe(true);
    expect(domainMatches("anna@notalpha.example", ["alpha.example"])).toBe(false);
    expect(evaluate({ all: [{ field: "organization", op: "in", values: ["orgA"] }] }).matched).toBe(true);
    expect(evaluate({ all: [{ field: "organization", op: "not_in", values: ["orgA"] }] }).matched).toBe(false);
    expect(evaluate({ all: [{ field: "contactEmail", op: "domain_any", values: ["alpha.example"] }] }).matched).toBe(true);
    expect(evaluate({ all: [{ field: "contactEmail", op: "equals_any", values: ["anna@alpha.example"] }] }).matched).toBe(true);
    expect(evaluate({ all: [{ field: "contactEmail", op: "missing", values: [] }] }, ticket({ contact: null })).matched).toBe(true);
    expect(evaluate({ all: [{ field: "category", op: "in", values: ["none"] }] }).matched).toBe(true);
    expect(evaluate({ all: [{ field: "category", op: "in", values: ["cat1"] }] }, ticket({ categoryId: "cat1" })).matched).toBe(true);
    expect(evaluate({ all: [{ field: "tags", op: "has_any", values: ["drucker", "sap"] }] }).matched).toBe(true);
    expect(evaluate({ all: [{ field: "tags", op: "has_all", values: ["drucker", "sap"] }] }).matched).toBe(false);
    expect(evaluate({ all: [{ field: "tags", op: "has_none", values: ["sap"] }] }).matched).toBe(true);
    expect(evaluate({ all: [{ field: "assignee", op: "empty", values: [] }] }).matched).toBe(true);
    expect(evaluate({ all: [{ field: "assignee", op: "set", values: [] }] }).matched).toBe(false);
    expect(evaluate({ all: [{ field: "assignee", op: "not_in", values: ["u1"] }] }).matched).toBe(true);
    expect(evaluate({ all: [{ field: "assignee", op: "in", values: ["u1"] }] }, ticket({ assigneeId: "u1" })).matched).toBe(true);
    expect(evaluate({ all: [{ field: "contract", op: "exists", values: [] }] }).matched).toBe(true);
    expect(evaluate({ all: [{ field: "contract", op: "sla_in", values: ["sla-premium"] }] }).matched).toBe(true);
    expect(evaluate({ all: [{ field: "contract", op: "none", values: [] }] }, ticket({ contract: null })).matched).toBe(true);
    expect(evaluate({ all: [{ field: "vip", op: "is", value: true }] }).matched).toBe(false);
    expect(evaluate({ all: [{ field: "vip", op: "is", value: true }] }, ticket({ isVip: true })).matched).toBe(true);
  });

  it("kennt die Geschäftszeit in der Zeitzone der Richtlinie", () => {
    expect(isWithinBusinessHours(at("2026-10-21T10:00:00Z"), FALLBACK_BUSINESS_HOURS)).toBe(true); // Mi 12:00
    expect(isWithinBusinessHours(at("2026-10-21T15:30:00Z"), FALLBACK_BUSINESS_HOURS)).toBe(false); // Mi 17:30
    expect(isWithinBusinessHours(at("2026-10-24T10:00:00Z"), FALLBACK_BUSINESS_HOURS)).toBe(false); // Sa
    expect(evaluate({ all: [{ field: "businessHours", op: "is", value: false }] }, ticket(), "", at("2026-10-24T10:00:00Z")).matched).toBe(true);
  });

  it("beschreibt Bedingungen, Aktionen und Zeitpunkte lesbar", () => {
    expect(describeCondition({ field: "subject", op: "contains_any", values: ["System steht"] })).toBe("Betreff enthält eines von „System steht“");
    expect(describeCondition({ field: "category", op: "in", values: ["c1"] }, { categories: new Map([["c1", "SAP"]]) })).toBe("Kategorie ist eine von: SAP");
    expect(describeAction({ type: "ASSIGN", mode: "LEAST_OPEN", pool: [] })).toBe("Zuweisen: Gleichmäßig nach offenen Tickets");
    expect(describeTimeTrigger({ kind: "STATUS_SINCE", status: "PENDING", amount: 3, unit: "BUSINESS_DAYS" })).toBe("Status „Wartet auf Kunde“ seit 3 Werktagen");
    expect(describeTimeTrigger({ kind: "SLA_DUE_IN", amount: 1, unit: "HOURS" })).toBe("SLA-Frist läuft in 1 Stunde ab");
  });
});

describe("Regeln: Planung der Aktionen", () => {
  const plan = (actions: RuleAction[], t = ticket(), extra: Partial<Parameters<typeof planFieldChanges>[2]> = {}) => planFieldChanges(actions, t, { allowAutoSolve: false, categoryName: (id) => (id === "cat1" ? "SAP" : null), ...extra });

  it("fasst alle Feldänderungen zu einem Änderungssatz zusammen und überspringt, was schon stimmt", () => {
    const result = plan([
      { type: "SET_PRIORITY", priority: "URGENT" },
      { type: "ADD_TAGS", tags: ["stillstand", "drucker"] },
      { type: "REMOVE_TAGS", tags: ["fehlt"] },
      { type: "SET_CATEGORY", categoryId: "cat1" },
    ]);
    expect(result.patch).toEqual({ priority: "URGENT", tags: ["drucker", "stillstand"], categoryId: "cat1" });
    expect(result.steps.map((s) => s.outcome)).toEqual(["apply", "apply", "noop", "apply"]);
    expect(plan([{ type: "SET_PRIORITY", priority: "NORMAL" }]).patch).toEqual({});
    expect(plan([{ type: "SET_CATEGORY", categoryId: "gone" }]).steps[0]).toMatchObject({ outcome: "skip" });
  });

  it("setzt „Gelöst“ und „Geschlossen“ nur mit Freigabe und nur zeitbasiert", () => {
    expect(ruleSchema.safeParse({ name: "x", trigger: "TICKET_CREATED", actions: [{ type: "SET_STATUS", status: "CLOSED" }] }).success).toBe(false);
    const close = { type: "SET_STATUS", status: "CLOSED" } as const;
    expect(plan([close], ticket({ status: "PENDING" })).steps[0]).toMatchObject({ outcome: "skip", detail: "„Geschlossen“ ist für diese Regel nicht freigegeben" });
    expect(plan([close], ticket({ status: "PENDING" }), { allowAutoSolve: true }).patch).toEqual({ status: "CLOSED" });
    expect(ruleIssues({ trigger: "TIME_ELAPSED", triggerConfig: { time: { kind: "STATUS_SINCE", status: "PENDING", amount: 14, unit: "DAYS" } }, actions: [close] })).toEqual([]);
    expect(ruleIssues({ trigger: "TIME_ELAPSED", triggerConfig: { time: { kind: "STATUS_SINCE", status: "SOLVED", amount: 7, unit: "DAYS" } }, actions: [close] })).toEqual([]);
    expect(ruleIssues({ trigger: "TIME_ELAPSED", triggerConfig: { time: { kind: "STATUS_SINCE", status: "OPEN", amount: 7, unit: "DAYS" } }, actions: [close] }).length).toBe(1);
    const solve = { type: "SET_STATUS", status: "SOLVED" } as const;
    expect(plan([solve], ticket({ status: "PENDING" })).steps[0]).toMatchObject({ outcome: "skip", detail: "„Gelöst“ ist für diese Regel nicht freigegeben" });
    expect(plan([solve], ticket({ status: "PENDING" }), { allowAutoSolve: true }).patch).toEqual({ status: "SOLVED" });
    // Gelöst nur bei „Wartet auf Kunde seit …“.
    expect(ruleIssues({ trigger: "TICKET_CREATED", triggerConfig: {}, actions: [solve] }).length).toBe(1);
    expect(ruleIssues({ trigger: "TIME_ELAPSED", triggerConfig: { time: { kind: "STATUS_SINCE", status: "PENDING", amount: 5, unit: "BUSINESS_DAYS" } }, actions: [solve] })).toEqual([]);
    expect(ruleIssues({ trigger: "TIME_ELAPSED", triggerConfig: { time: { kind: "STATUS_SINCE", status: "OPEN", amount: 5, unit: "DAYS" } }, actions: [solve] }).length).toBe(1);
  });

  it("erlaubt E-Mails an Kunden nur bei zeitbasierten Regeln", () => {
    const email = { type: "EMAIL_CUSTOMER", templateId: "tpl" } as const;
    expect(ruleIssues({ trigger: "CUSTOMER_MESSAGE", triggerConfig: {}, actions: [email] })[0]?.message).toMatch(/nur bei zeitbasierten Regeln/);
    expect(ruleIssues({ trigger: "TIME_ELAPSED", triggerConfig: { time: { kind: "NO_CUSTOMER_REPLY", amount: 2, unit: "DAYS" } }, actions: [email] })).toEqual([]);
    expect(ruleIssues({ trigger: "TIME_ELAPSED", triggerConfig: {}, actions: [email] })[0]?.message).toMatch(/fehlt die Angabe/);
  });

  it("weist reihum bzw. gleichmäßig nach offenen Tickets zu", () => {
    expect(pickRoundRobin(["a", "b", "c"], null)).toBe("a");
    expect(pickRoundRobin(["a", "b", "c"], "a")).toBe("b");
    expect(pickRoundRobin(["a", "b", "c"], "c")).toBe("a");
    expect(pickRoundRobin(["a", "b", "c"], "unbekannt")).toBe("a");
    expect(pickRoundRobin([], "a")).toBeNull();
    const counts = new Map([["a", 3], ["b", 1], ["c", 1]]);
    expect(pickLeastOpen(["a", "b", "c"], counts, null)).toBe("b");
    expect(pickLeastOpen(["a", "b", "c"], counts, "b")).toBe("c");
    expect(pickLeastOpen(["a", "b", "c"], counts, "c")).toBe("b");
    expect(pickLeastOpen(["a", "b"], new Map(), null)).toBe("a");
    const assigned = plan([{ type: "ASSIGN", mode: "LEAST_OPEN", pool: [] }], ticket(), { assignee: { userId: "b", name: "Ben" } });
    expect(assigned.patch).toEqual({ assigneeId: "b" });
    expect(plan([{ type: "ASSIGN", mode: "ROUND_ROBIN", pool: [] }], ticket(), { assignee: { unavailable: "Niemand da" } }).steps[0]).toMatchObject({ outcome: "skip", detail: "Niemand da" });
  });

  it("setzt Platzhalter maskiert ein", () => {
    const values = { ticketReference: "SD-1042", ticketSubject: "<b>Druck</b> & Co", contactName: "Anna", agentName: "Ben" };
    expect(renderPlaceholdersHtml("<p>{{contact.name}}: {{ticket.subject}} ({{ticket.number}}) {{agent.name}} {{unbekannt}}</p>", values)).toBe("<p>Anna: &lt;b&gt;Druck&lt;/b&gt; &amp; Co (SD-1042) Ben {{unbekannt}}</p>");
    expect(renderPlaceholdersText("Bitte #{{ticket.number}} prüfen", values)).toBe("Bitte #SD-1042 prüfen");
  });

  it("prüft Makros: mindestens eine Aktion, Text oder Vorlage, Bearbeiter bei „Person“", () => {
    expect(macroActionsSchema.safeParse({}).success).toBe(false);
    expect(macroActionsSchema.safeParse({ status: "PENDING" }).success).toBe(true);
    expect(macroActionsSchema.safeParse({ status: "CLOSED" }).success).toBe(false);
    expect(macroActionsSchema.safeParse({ text: { kind: "PUBLIC_REPLY", bodyHtml: "<p> </p>" } }).success).toBe(false);
    expect(macroActionsSchema.safeParse({ text: { kind: "PUBLIC_REPLY", bodyHtml: "", templateId: "tpl" } }).success).toBe(true);
    expect(macroActionsSchema.safeParse({ assignee: { mode: "USER" } }).success).toBe(false);
  });
});

describe("Regeln: zeitbasierte Auslöser", () => {
  it("zählt Werktage in der Zeitzone der Richtlinie (Wochenende übersprungen)", () => {
    // Freitag 15:00 Berlin + 3 Werktage = Mittwoch 15:00
    expect(addWorkdays(at("2026-10-23T13:00:00Z"), 3, FALLBACK_BUSINESS_HOURS).toISOString()).toBe("2026-10-28T14:00:00.000Z"); // Winterzeit ab 25.10.
    expect(addWorkdays(at("2026-10-19T08:00:00Z"), 1, FALLBACK_BUSINESS_HOURS).toISOString()).toBe("2026-10-20T08:00:00.000Z");
  });

  it("greift je Zeitraum einmal: gleicher Schlüssel bei jedem Lauf, neuer Schlüssel nach einem neuen Statuswechsel", () => {
    const trigger = { kind: "STATUS_SINCE", status: "PENDING", amount: 2, unit: "BUSINESS_DAYS" } as const;
    const waiting = ticket({ status: "PENDING", statusChangedAt: at("2026-10-19T08:00:00Z") }); // Montag
    expect(timeTriggerState(trigger, waiting, at("2026-10-20T09:00:00Z")).due).toBe(false);
    const first = timeTriggerState(trigger, waiting, at("2026-10-21T08:05:00Z"));
    const later = timeTriggerState(trigger, waiting, at("2026-10-21T12:00:00Z"));
    expect(first.due).toBe(true);
    expect(first.periodKey).toBe(later.periodKey);
    const again = timeTriggerState(trigger, ticket({ status: "PENDING", statusChangedAt: at("2026-10-22T08:00:00Z") }), at("2026-10-26T12:00:00Z"));
    expect(again.due).toBe(true);
    expect(again.periodKey).not.toBe(first.periodKey);
    // Anderer Status, geschlossen, gelöscht: trifft nicht zu.
    expect(timeTriggerState(trigger, ticket({ status: "OPEN" }), NOW).anchor).toBeNull();
    expect(timeTriggerState(trigger, ticket({ status: "PENDING", deletedAt: NOW }), NOW).due).toBe(false);
  });

  it("unterscheidet „Kunde wartet“ und „ohne Antwort des Kunden“", () => {
    const customerWaiting = ticket({ lastCustomerMessageAt: at("2026-10-20T08:00:00Z"), lastAgentReplyAt: at("2026-10-19T08:00:00Z") });
    expect(timeTriggerState({ kind: "CUSTOMER_WAITING", amount: 4, unit: "HOURS" }, customerWaiting, NOW).due).toBe(true);
    expect(timeTriggerState({ kind: "NO_CUSTOMER_REPLY", amount: 4, unit: "HOURS" }, customerWaiting, NOW).anchor).toBeNull();
    const agentWaiting = ticket({ lastCustomerMessageAt: at("2026-10-19T07:00:00Z"), lastAgentReplyAt: at("2026-10-19T08:00:00Z") });
    expect(timeTriggerState({ kind: "NO_CUSTOMER_REPLY", amount: 1, unit: "DAYS" }, agentWaiting, NOW).due).toBe(true);
    expect(timeTriggerState({ kind: "CUSTOMER_WAITING", amount: 1, unit: "DAYS" }, agentWaiting, NOW).anchor).toBeNull();
  });

  it("meldet SLA-Fristen vor Ablauf und fällige Wiedervorlagen", () => {
    const sla = ticket({ firstResponseDueAt: at("2026-10-21T10:20:00Z"), resolutionDueAt: at("2026-10-22T10:00:00Z") });
    const state = timeTriggerState({ kind: "SLA_DUE_IN", amount: 30, unit: "MINUTES" }, sla, NOW);
    expect(state).toMatchObject({ due: true, periodKey: "sla:firstResponse:2026-10-21T10:20:00.000Z" });
    expect(timeTriggerState({ kind: "SLA_DUE_IN", amount: 10, unit: "MINUTES" }, sla, NOW).due).toBe(false);
    expect(timeTriggerState({ kind: "FOLLOW_UP_DUE" }, ticket({ followUpAt: at("2026-10-21T09:00:00Z") }), NOW).due).toBe(true);
    expect(timeTriggerState({ kind: "FOLLOW_UP_DUE" }, ticket({ followUpAt: at("2026-10-21T11:00:00Z") }), NOW).due).toBe(false);
  });
});

describe("Regeln: Schleifenschutz", () => {
  it("Ereignisse, die eine Regel ausgelöst hat, lösen keine Regeln aus (ohne Datenbankzugriff)", async () => {
    await expect(runEventRules("TICKET_UPDATED", { eventId: "e1", ticketId: "t1", fields: ["priority"], causedByRuleId: "r1" })).resolves.toEqual({});
  });
});

describe("Regeln und Makros im Audit-Log", () => {
  it("nennt Regel bzw. Makro als Urheber und beschreibt Freigaben", () => {
    expect(describeAuditEntry({ action: "ticket.update", changes: { priority: { from: "NORMAL", to: "URGENT" } }, metadata: { source: "rule", ruleId: "r1", ruleName: "Stillstand" } })).toBe("Priorität: Normal → Dringend; durch Regel „Stillstand“");
    expect(describeAuditEntry({ action: "ticket.update", changes: { status: { from: "OPEN", to: "PENDING" } }, metadata: { source: "macro", macroId: "m1", macroName: "Rückfrage" } })).toBe("Status: Offen → Wartet auf Kunde; mit Makro „Rückfrage“");
    expect(describeAuditEntry({ action: "rule.update", metadata: { name: "Erinnerung", changed: ["allowCustomerEmail"], allowCustomerEmail: true } })).toBe("„Erinnerung“; E-Mails an Kunden freigegeben");
    expect(describeAuditEntry({ action: "mail.rule_reminder", metadata: { to: "anna@alpha.example", ruleName: "Erinnerung" } })).toBe("an anna@alpha.example; durch Regel „Erinnerung“");
    expect(auditActionLabel("macro.apply")).toBe("Makro angewendet");
  });
});
