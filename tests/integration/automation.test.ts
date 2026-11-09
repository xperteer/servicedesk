import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { contactCtx, type Ctx } from "@/lib/context";
import { inTransaction, prisma } from "@/lib/db";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { MAX_EXECUTIONS_PER_TICKET_PER_HOUR, processTimeRules } from "@/modules/automation/engine";
import { applyMacro, bulkApplyMacro, createMacro, deleteMacro, listMacros, updateMacro } from "@/modules/automation/macros";
import { macroSchema, ruleSchema, type RuleInput } from "@/modules/automation/schemas";
import { createRule, deleteRule, duplicateRule, listRuleExecutions, listRules, reorderRules, testRule, updateRule } from "@/modules/automation/service";
import { sendQueuedMail, setOutboundSleep } from "@/modules/mail/outbound";
import { syncMailbox } from "@/modules/mail/inbound";
import { addComment, createTicket, createTicketForContact, getTicket, getTimeline, updateTicket } from "@/modules/tickets/service";
import { deleteTicket } from "@/modules/tickets/trash";
import { createCommentSchema, createTicketSchema } from "@/modules/tickets/schemas";
import { dispatchOutbox } from "@/worker/jobs";
import type { FakeGraph } from "../support/fake-graph";
import { html, seedFixtures, type Fixtures } from "./helpers";
import { createMailbox, disableMail, pointAppAtFakeGraph, startFakeGraph, stopFakeGraph } from "./mail-helpers";

let f: Fixtures;

const newRule = (ctx: Ctx, input: RuleInput) => createRule(ctx, ruleSchema.parse({ isActive: true, ...input }));
const ticket = (ctx: Ctx, overrides: object = {}) =>
  createTicket(ctx, createTicketSchema.parse({ subject: "Lieferscheindruck verschoben", descriptionHtml: html("Das Layout ist verschoben."), organizationId: f.orgA.id, contactId: f.contactA.id, ...overrides }));
const executions = (ruleId?: string) => prisma.automationRuleExecution.findMany({ where: ruleId ? { ruleId } : {}, orderBy: { at: "asc" } });
const drain = async () => {
  // Bis keine neuen Ereignisse mehr entstehen (Regeln erzeugen selbst Ereignisse).
  for (let i = 0; i < 5; i++) if ((await dispatchOutbox()).processed === 0) break;
};

beforeEach(async () => {
  f = await seedFixtures();
});

describe("Regeln: Ereignisse", () => {
  it("„Ticket erstellt“: setzt Priorität und Tag, protokolliert „durch Regel“ und zeigt es im Verlauf", async () => {
    const rule = await newRule(f.adminCtx, {
      name: "Dringend bei Systemstillstand",
      trigger: "TICKET_CREATED",
      conditions: { all: [{ field: "subject", op: "contains_any", values: ["System steht", "Produktionsstillstand"] }] },
      actions: [{ type: "SET_PRIORITY", priority: "URGENT" }, { type: "ADD_TAGS", tags: ["stillstand"] }],
    });
    const other = await ticket(f.agentCtx);
    const hit = await ticket(f.agentCtx, { subject: "Bei uns SYSTEM STEHT seit 8 Uhr" });
    await drain();

    expect((await getTicket(f.adminCtx, hit.id)).priority).toBe("URGENT");
    expect((await getTicket(f.adminCtx, hit.id)).tags).toEqual(["stillstand"]);
    expect((await getTicket(f.adminCtx, other.id)).priority).toBe("NORMAL");
    const log = await prisma.auditLog.findFirstOrThrow({ where: { ticketId: hit.id, action: "ticket.update" } });
    expect(log).toMatchObject({ actorType: "SYSTEM", actorUserId: null, metadata: { source: "rule", ruleId: rule.id, ruleName: "Dringend bei Systemstillstand" } });
    const timeline = await getTimeline(f.adminCtx, hit.id);
    expect(timeline.events.find((e) => e.action === "ticket.update")).toMatchObject({ actorName: "Regel „Dringend bei Systemstillstand“", changes: { priority: { from: "NORMAL", to: "URGENT" } } });
    const [exec] = await executions(rule.id);
    expect(exec).toMatchObject({ ticketId: hit.id, status: "APPLIED", trigger: "TICKET_CREATED" });
    expect((await listRuleExecutions(f.adminCtx, rule.id))[0]).toMatchObject({ ticketNumber: hit.number, ticketSubject: "Bei uns SYSTEM STEHT seit 8 Uhr", status: "APPLIED" });
    expect((await listRules(f.adminCtx))[0]).toMatchObject({ id: rule.id, recent: { applied: 1, skipped: 0, failed: 0 }, invalid: null });
  });

  it("„Ticket erstellt“ gilt für alle Kanäle – auch für das Kundenportal", async () => {
    await newRule(f.adminCtx, { name: "Portal markieren", trigger: "TICKET_CREATED", conditions: { all: [{ field: "channel", op: "in", values: ["PORTAL"] }] }, actions: [{ type: "ADD_TAGS", tags: ["portal"] }] });
    const portal = contactCtx({ id: f.contactA.id, organizationId: f.orgA.id, name: "Anna Albrecht", email: "anna@alpha.example", seesAllCompanyTickets: false });
    const created = await inTransaction(prisma, (tx) => createTicketForContact(tx, portal, { subject: "Frage aus dem Portal", descriptionHtml: html("Hallo"), requestedPriority: null }));
    const manual = await ticket(f.agentCtx);
    await drain();
    expect((await getTicket(f.adminCtx, created.id)).tags).toEqual(["portal"]);
    expect((await getTicket(f.adminCtx, manual.id)).tags).toEqual([]);
  });

  it("„Ticket aktualisiert“ nur bei den gewählten Feldern; „Kundennachricht eingegangen“ prüft den Nachrichtentext", async () => {
    const updated = await newRule(f.adminCtx, {
      name: "Kategorie bei Dringend",
      trigger: "TICKET_UPDATED",
      triggerConfig: { fields: ["priority"] },
      conditions: { all: [{ field: "priority", op: "in", values: ["URGENT"] }] },
      actions: [{ type: "SET_CATEGORY", categoryId: f.category.id }],
    });
    const message = await newRule(f.adminCtx, {
      name: "Notiz bei Rückruf",
      trigger: "CUSTOMER_MESSAGE",
      conditions: { all: [{ field: "text", op: "contains_any", values: ["Rückruf"] }] },
      actions: [{ type: "ADD_NOTE", bodyHtml: "<p>Kunde bittet um Rückruf zu {{ticket.number}}.</p>" }, { type: "NOTIFY", recipients: "ASSIGNEE", message: "Rückruf erbeten: {{ticket.subject}}" }],
    });
    const t = await ticket(f.agentCtx, { assigneeId: f.agent.id });
    await drain();
    await updateTicket(f.agentCtx, t.id, { tags: ["x"] });
    await drain();
    expect((await getTicket(f.adminCtx, t.id)).category).toBeNull();
    await updateTicket(f.agentCtx, t.id, { priority: "URGENT" });
    await drain();
    expect((await getTicket(f.adminCtx, t.id)).category?.id).toBe(f.category.id);
    expect(await executions(updated.id)).toHaveLength(1);

    await addComment(f.agentCtx, t.id, createCommentSchema.parse({ kind: "CUSTOMER_MESSAGE", bodyHtml: html("Alles gut, danke") }));
    await drain();
    expect(await executions(message.id)).toHaveLength(0);
    await addComment(f.agentCtx, t.id, createCommentSchema.parse({ kind: "CUSTOMER_MESSAGE", bodyHtml: html("Bitte um RÜCKRUF heute") }));
    await drain();
    expect(await executions(message.id)).toHaveLength(1);
    const timeline = await getTimeline(f.adminCtx, t.id);
    const note = timeline.comments.find((c) => c.rule);
    expect(note).toMatchObject({ visibility: "INTERNAL", authorType: "SYSTEM", rule: { id: message.id, name: "Notiz bei Rückruf" } });
    expect(note!.bodyHtml).toContain("Kunde bittet um Rückruf zu SD-");
    const notification = await prisma.notification.findFirstOrThrow({ where: { userId: f.agent.id, type: "RULE_NOTIFICATION" } });
    expect(notification).toMatchObject({ ticketId: t.id, title: "Rückruf erbeten: Lieferscheindruck verschoben", body: "Regel „Notiz bei Rückruf“" });
    expect(await prisma.auditLog.count({ where: { ticketId: t.id, action: "rule.notify" } })).toBe(1);
  });

  it("Schleifenschutz: Änderungen einer Regel lösen keine Regeln aus – auch nicht dieselbe", async () => {
    // Diese Regel würde sich ohne Schutz endlos selbst auslösen (jede Änderung ändert die Tags erneut).
    const ping = await newRule(f.adminCtx, { name: "Ping", trigger: "TICKET_UPDATED", actions: [{ type: "ADD_TAGS", tags: ["ping"] }] });
    const pong = await newRule(f.adminCtx, { name: "Pong", trigger: "TICKET_UPDATED", conditions: { all: [{ field: "tags", op: "has_any", values: ["ping"] }] }, actions: [{ type: "REMOVE_TAGS", tags: ["ping"] }] });
    const t = await ticket(f.agentCtx);
    await drain();
    await updateTicket(f.agentCtx, t.id, { priority: "HIGH" });
    await drain();
    await drain();
    // „Ping“ läuft einmal (Änderung durch den Mitarbeiter); „Pong“ sieht danach den Tag – aber nur als Folge derselben
    // Änderung des Mitarbeiters, nicht als Folge der Regel „Ping“.
    expect(await executions(ping.id)).toHaveLength(1);
    expect((await executions(pong.id)).length).toBeLessThanOrEqual(1);
    const ruleEvents = await prisma.outboxEvent.findMany({ where: { aggregateId: t.id, type: "ticket.updated" } });
    expect(ruleEvents.filter((e) => (e.payload as { causedByRuleId?: string }).causedByRuleId).length).toBeGreaterThan(0);
    expect(await prisma.outboxEvent.count({ where: { processedAt: null } })).toBe(0);
  });

  it("je Ereignis höchstens einmal und höchstens 20 Ausführungen je Ticket und Stunde", async () => {
    const rule = await newRule(f.adminCtx, { name: "Tag", trigger: "TICKET_UPDATED", actions: [{ type: "ADD_TAGS", tags: ["gesehen"] }] });
    const t = await ticket(f.agentCtx);
    await drain();
    await updateTicket(f.agentCtx, t.id, { priority: "HIGH" });
    await drain();
    // Dasselbe Ereignis noch einmal verarbeiten (z. B. nach einem Absturz): keine zweite Ausführung.
    await prisma.outboxEvent.updateMany({ where: { type: "ticket.updated" }, data: { processedAt: null, attempts: 0 } });
    await drain();
    expect(await executions(rule.id)).toHaveLength(1);

    await prisma.automationRuleExecution.createMany({
      data: Array.from({ length: MAX_EXECUTIONS_PER_TICKET_PER_HOUR }, (_, i) => ({ id: `fill-${i}`, ruleId: rule.id, ticketId: t.id, trigger: "TICKET_UPDATED" as const, status: "APPLIED" as const, dedupeKey: `fill-${i}` })),
    });
    await updateTicket(f.agentCtx, t.id, { priority: "LOW", tags: [] });
    await drain();
    const last = (await executions(rule.id)).at(-1)!;
    expect(last.status).toBe("SKIPPED");
    expect(JSON.stringify(last.summary)).toContain("Obergrenze erreicht");
    expect((await getTicket(f.adminCtx, t.id)).tags).toEqual([]);
  });

  it("verteilt reihum und gleichmäßig nach offenen Tickets – nur an aktive Mitarbeiter mit Zugriff", async () => {
    const rr = await newRule(f.adminCtx, { name: "Reihum", trigger: "TICKET_CREATED", conditions: { all: [{ field: "organization", op: "in", values: [f.orgB.id] }] }, actions: [{ type: "ASSIGN", mode: "ROUND_ROBIN", pool: [f.admin.id, f.agent.id, f.restricted.id] }] });
    const assigned: (string | null)[] = [];
    for (let i = 0; i < 3; i++) {
      const t = await ticket(f.agentCtx, { organizationId: f.orgB.id, contactId: f.contactB.id });
      await drain();
      assigned.push((await getTicket(f.adminCtx, t.id)).assignee?.id ?? null);
    }
    // Rita hat keinen Zugriff auf Kunde B: nur Ada und Ben, abwechselnd.
    expect(assigned).toEqual([f.admin.id, f.agent.id, f.admin.id]);
    await updateRule(f.adminCtx, rr.id, { isActive: false });

    await newRule(f.adminCtx, { name: "Gleichmäßig", trigger: "TICKET_CREATED", conditions: { all: [{ field: "assignee", op: "empty", values: [] }] }, actions: [{ type: "ASSIGN", mode: "LEAST_OPEN", pool: [] }] });
    // Ben hat 1 offenes Ticket, Ada 2, Rita 0 (hat Zugriff auf Kunde A).
    const t = await ticket(f.agentCtx);
    await drain();
    expect((await getTicket(f.adminCtx, t.id)).assignee?.id).toBe(f.restricted.id);
    await prisma.user.update({ where: { id: f.restricted.id }, data: { isActive: false } });
    const t2 = await ticket(f.agentCtx);
    await drain();
    expect((await getTicket(f.adminCtx, t2.id)).assignee?.id).toBe(f.agent.id);
  });

  it("ausgeschaltete Regeln und Tickets im Papierkorb bleiben unberührt; „Testen“ ändert nichts", async () => {
    const rule = await newRule(f.adminCtx, { name: "Hoch", isActive: false, trigger: "TICKET_CREATED", actions: [{ type: "SET_PRIORITY", priority: "HIGH" }] });
    const t = await ticket(f.agentCtx);
    await drain();
    expect((await getTicket(f.adminCtx, t.id)).priority).toBe("NORMAL");

    const result = await testRule(f.adminCtx, { ticket: String(t.number), ruleId: rule.id, rule: { trigger: "TICKET_CREATED", actions: [{ type: "SET_PRIORITY", priority: "HIGH" }, { type: "SET_STATUS", status: "PENDING" }], conditions: { all: [{ field: "status", op: "in", values: ["NEW"] }], any: [] } } });
    expect(result).toMatchObject({ conditionsMatched: true, wouldRun: true, conditions: [{ group: "all", index: 0, matched: true }] });
    expect(result.steps).toEqual([
      { type: "SET_PRIORITY", outcome: "apply", detail: "Priorität: Normal → Hoch" },
      { type: "SET_STATUS", outcome: "apply", detail: "Status: Neu → Wartet auf Kunde" },
    ]);
    expect((await getTicket(f.adminCtx, t.id)).priority).toBe("NORMAL");
    expect(await executions()).toHaveLength(0);

    await updateRule(f.adminCtx, rule.id, { trigger: "TICKET_UPDATED" });
    await updateRule(f.adminCtx, rule.id, { isActive: true });
    await deleteTicket(f.agentCtx, t.id);
    await prisma.outboxEvent.create({ data: { type: "ticket.updated", aggregateType: "ticket", aggregateId: t.id, organizationId: f.orgA.id, payload: { ticketId: t.id, organizationId: f.orgA.id, fields: ["subject"] } } });
    await drain();
    expect(await executions(rule.id)).toHaveLength(0);
  });
});

describe("Regeln: zeitbasiert", () => {
  const days = (n: number) => new Date(Date.now() - n * 86_400_000);

  it("„Wartet auf Kunde seit …“: je Zeitraum einmal; nach erneutem Warten wieder", async () => {
    const rule = await newRule(f.adminCtx, {
      name: "Nachfassen",
      trigger: "TIME_ELAPSED",
      triggerConfig: { time: { kind: "STATUS_SINCE", status: "PENDING", amount: 2, unit: "DAYS" } },
      actions: [{ type: "ADD_TAGS", tags: ["nachfassen"] }, { type: "NOTIFY", recipients: "ASSIGNEE", message: "" }],
    });
    const t = await ticket(f.agentCtx, { assigneeId: f.agent.id });
    await updateTicket(f.agentCtx, t.id, { status: "PENDING" });
    await drain();
    expect(await processTimeRules()).toEqual({});
    await prisma.ticket.update({ where: { id: t.id }, data: { statusChangedAt: days(3) } });
    expect(await processTimeRules()).toEqual({ applied: 1 });
    expect(await processTimeRules()).toEqual({});
    await drain();
    expect((await getTicket(f.adminCtx, t.id)).tags).toEqual(["nachfassen"]);
    expect(await prisma.notification.count({ where: { userId: f.agent.id, type: "RULE_NOTIFICATION", title: "Regel „Nachfassen“" } })).toBe(1);

    // Neuer Zeitraum: wieder geöffnet, erneut auf „Wartet auf Kunde“, wieder 3 Tage – die Regel greift noch einmal.
    await updateTicket(f.agentCtx, t.id, { status: "OPEN", tags: [] });
    await updateTicket(f.agentCtx, t.id, { status: "PENDING" });
    await prisma.ticket.update({ where: { id: t.id }, data: { statusChangedAt: days(4) } });
    expect(await processTimeRules()).toEqual({ applied: 1 });
    expect(await executions(rule.id)).toHaveLength(2);
  });

  it("„Gelöst“ nach Warten auf den Kunden nur mit Freigabe", async () => {
    const rule = await newRule(f.adminCtx, {
      name: "Automatisch lösen",
      trigger: "TIME_ELAPSED",
      triggerConfig: { time: { kind: "STATUS_SINCE", status: "PENDING", amount: 10, unit: "BUSINESS_DAYS" } },
      actions: [{ type: "SET_STATUS", status: "SOLVED" }],
    });
    const t = await ticket(f.agentCtx, { assigneeId: f.agent.id });
    await updateTicket(f.agentCtx, t.id, { status: "PENDING" });
    await prisma.ticket.update({ where: { id: t.id }, data: { statusChangedAt: days(30) } });
    expect(await processTimeRules()).toEqual({ skipped: 1 });
    expect((await getTicket(f.adminCtx, t.id)).status).toBe("PENDING");
    expect((await listRuleExecutions(f.adminCtx, rule.id))[0]!.summary[0]).toMatchObject({ outcome: "skip", detail: "„Gelöst“ ist für diese Regel nicht freigegeben" });

    await updateRule(f.adminCtx, rule.id, { allowAutoSolve: true });
    // Neuer Zeitraum (der vorige ist protokolliert): erneut wartend.
    await updateTicket(f.agentCtx, t.id, { status: "OPEN" });
    await updateTicket(f.agentCtx, t.id, { status: "PENDING" });
    await prisma.ticket.update({ where: { id: t.id }, data: { statusChangedAt: days(30) } });
    expect(await processTimeRules()).toEqual({ applied: 1 });
    expect((await getTicket(f.adminCtx, t.id)).status).toBe("SOLVED");
    // „Geschlossen“ nur bei „Zeit seit … überschritten“ mit „Wartet auf Kunde“ oder „Gelöst“ – sonst lehnt das Schema es ab.
    await expect(
      updateRule(f.adminCtx, rule.id, { triggerConfig: { time: { kind: "FOLLOW_UP_DUE" } }, actions: [{ type: "SET_STATUS", status: "CLOSED" }] }),
    ).rejects.toBeInstanceOf(ValidationError);
    await updateRule(f.adminCtx, rule.id, { actions: [{ type: "SET_STATUS", status: "CLOSED" }] });
    await updateTicket(f.agentCtx, t.id, { status: "OPEN" });
    await updateTicket(f.agentCtx, t.id, { status: "PENDING" });
    await prisma.ticket.update({ where: { id: t.id }, data: { statusChangedAt: days(30) } });
    expect(await processTimeRules()).toEqual({ applied: 1 });
    expect((await getTicket(f.adminCtx, t.id)).status).toBe("CLOSED");
  });

  it("Wiedervorlage fällig und SLA-Frist in X Minuten", async () => {
    await newRule(f.adminCtx, { name: "Wiedervorlage", trigger: "TIME_ELAPSED", triggerConfig: { time: { kind: "FOLLOW_UP_DUE" } }, actions: [{ type: "ADD_TAGS", tags: ["wv"] }] });
    await newRule(f.adminCtx, { name: "SLA", trigger: "TIME_ELAPSED", triggerConfig: { time: { kind: "SLA_DUE_IN", amount: 30, unit: "MINUTES" } }, actions: [{ type: "SET_PRIORITY", priority: "HIGH" }] });
    const a = await ticket(f.agentCtx);
    const b = await ticket(f.agentCtx);
    await updateTicket(f.agentCtx, a.id, { followUpAt: new Date(Date.now() - 60_000).toISOString() });
    await prisma.ticket.update({ where: { id: b.id }, data: { firstResponseDueAt: new Date(Date.now() + 10 * 60_000) } });
    await prisma.ticket.update({ where: { id: a.id }, data: { firstResponseDueAt: new Date(Date.now() + 5 * 3_600_000), resolutionDueAt: null } });
    expect(await processTimeRules()).toEqual({ applied: 2 });
    expect((await getTicket(f.adminCtx, a.id)).tags).toEqual(["wv"]);
    expect((await getTicket(f.adminCtx, b.id)).priority).toBe("HIGH");
    expect((await getTicket(f.adminCtx, a.id)).priority).toBe("NORMAL");
  });
});

describe("Regeln: Erinnerung per E-Mail an den Kunden", () => {
  let fake: FakeGraph;
  beforeAll(async () => {
    fake = await startFakeGraph();
    setOutboundSleep(async () => undefined);
  });
  afterAll(async () => {
    setOutboundSleep(undefined);
    await stopFakeGraph(fake);
  });
  beforeEach(async () => {
    pointAppAtFakeGraph(fake);
    fake.sent.length = 0;
    fake.messages.clear();
    await createMailbox(fake, { signatureHtml: "<p>Viele Grüße<br>{{agent.name}}</p>" });
  });

  const reminderRule = async (allowCustomerEmail: boolean) => {
    const template = await prisma.replyTemplate.create({ data: { name: "Erinnerung", bodyHtml: "<p>Guten Tag {{contact.name}}, wir warten noch auf Ihre Rückmeldung zu {{ticket.number}}.</p>" } });
    return newRule(f.adminCtx, {
      name: "Erinnerung",
      trigger: "TIME_ELAPSED",
      triggerConfig: { time: { kind: "STATUS_SINCE", status: "PENDING", amount: 3, unit: "BUSINESS_DAYS" } },
      actions: [{ type: "EMAIL_CUSTOMER", templateId: template.id }],
      allowCustomerEmail,
    });
  };
  /** Ticket, auf das der Mitarbeiter geantwortet hat und das seit 10 Tagen auf den Kunden wartet. */
  const waitingTicket = async (overrides: object = {}) => {
    const t = await ticket(f.agentCtx, { assigneeId: f.agent.id, ...overrides });
    await addComment(f.agentCtx, t.id, createCommentSchema.parse({ kind: "PUBLIC_REPLY", bodyHtml: html("Bitte senden Sie uns einen Screenshot."), setStatus: "PENDING" }));
    // Zeitlich stimmig in die Vergangenheit verschoben: Anfrage vor 11 Tagen, Antwort und „Wartet auf Kunde“ vor 10.
    const ago = (d: number) => new Date(Date.now() - d * 86_400_000);
    await prisma.ticket.update({ where: { id: t.id }, data: { createdAt: ago(11), lastCustomerMessageAt: ago(11), lastAgentReplyAt: ago(10), statusChangedAt: ago(10) } });
    await drain();
    return t;
  };

  it("sendet nur mit ausdrücklicher Freigabe – dann genau einmal, mit Signatur, im Verlauf erkennbar", async () => {
    const rule = await reminderRule(false);
    const t = await waitingTicket();
    expect(await processTimeRules()).toEqual({ skipped: 1 });
    expect(await prisma.mailMessage.count({ where: { direction: "OUTBOUND", comment: { ruleId: { not: null } } } })).toBe(0);
    expect((await listRuleExecutions(f.adminCtx, rule.id))[0]!.summary[0]).toMatchObject({ outcome: "skip", detail: "E-Mails an Kunden sind für diese Regel nicht freigegeben" });

    await updateRule(f.adminCtx, rule.id, { allowCustomerEmail: true });
    await prisma.automationRuleExecution.deleteMany({});
    expect(await processTimeRules()).toEqual({ applied: 1 });
    expect(await processTimeRules()).toEqual({});
    await drain();
    await sendQueuedMail();
    const reminders = fake.sent.filter((m) => m.bodyHtml.includes("wir warten noch"));
    expect(reminders).toHaveLength(1);
    expect(reminders[0]).toMatchObject({ to: ["anna@alpha.example"], cc: [] });
    expect(reminders[0]!.bodyHtml).toContain("Guten Tag Anna Albrecht");
    expect(reminders[0]!.bodyHtml).toContain("Ben Agent"); // Signatur mit dem Bearbeiter
    expect(reminders[0]!.headers).toContainEqual({ name: "x-auto-response-suppress", value: "All" });

    const detail = await getTicket(f.adminCtx, t.id);
    expect(detail.status).toBe("PENDING");
    const timeline = await getTimeline(f.adminCtx, t.id);
    const comment = timeline.comments.find((c) => c.rule)!;
    expect(comment).toMatchObject({ visibility: "PUBLIC", authorType: "SYSTEM", rule: { name: "Erinnerung" }, mail: { direction: "OUTBOUND", status: "SENT" } });
    expect(await prisma.auditLog.count({ where: { ticketId: t.id, action: "mail.rule_reminder", actorType: "SYSTEM" } })).toBe(1);
  });

  it("sendet nicht, wenn der Kunde inzwischen geantwortet hat, ohne Ansprechpartner oder im Papierkorb", async () => {
    await reminderRule(true);
    const replied = await waitingTicket();
    // Kunde antwortet per E-Mail (öffnet das Ticket wieder) – der Mitarbeiter stellt wieder auf „Wartet auf Kunde“, ohne zu antworten.
    await addComment(f.agentCtx, replied.id, createCommentSchema.parse({ kind: "CUSTOMER_MESSAGE", bodyHtml: html("Screenshot anbei") }));
    await updateTicket(f.agentCtx, replied.id, { status: "PENDING" });
    await prisma.ticket.update({ where: { id: replied.id }, data: { statusChangedAt: new Date(Date.now() - 10 * 86_400_000) } });

    const noContact = await waitingTicket({ contactId: null });
    const trashed = await waitingTicket();
    await deleteTicket(f.agentCtx, trashed.id);
    // CC-Empfänger am Ticket erhalten nie eine Erinnerung.
    const withCc = await waitingTicket();
    await updateTicket(f.agentCtx, withCc.id, { ccEmails: ["chef@alpha.example"] });

    await processTimeRules();
    await drain();
    await sendQueuedMail();
    const reminders = fake.sent.filter((m) => m.bodyHtml.includes("wir warten noch"));
    expect(reminders).toHaveLength(1);
    expect(reminders[0]).toMatchObject({ to: ["anna@alpha.example"], cc: [] });
    const outcomes = await prisma.automationRuleExecution.findMany({ select: { ticketId: true, status: true, summary: true } });
    expect(outcomes.find((o) => o.ticketId === replied.id)).toMatchObject({ status: "SKIPPED" });
    expect(JSON.stringify(outcomes.find((o) => o.ticketId === replied.id)!.summary)).toContain("Der Kunde hat zuletzt geschrieben");
    expect(JSON.stringify(outcomes.find((o) => o.ticketId === noContact.id)!.summary)).toContain("kein Ansprechpartner");
    expect(outcomes.find((o) => o.ticketId === trashed.id)).toBeUndefined();
    expect(outcomes.find((o) => o.ticketId === withCc.id)).toMatchObject({ status: "APPLIED" });
  });

  it("„Ticket erstellt“ greift auch für Tickets aus dem E-Mail-Eingang; ohne E-Mail-Anbindung wird nichts gesendet", async () => {
    await prisma.organization.update({ where: { id: f.orgA.id }, data: { domains: ["alpha.example"] } });
    await newRule(f.adminCtx, { name: "E-Mail-Tickets", trigger: "TICKET_CREATED", conditions: { all: [{ field: "channel", op: "in", values: ["EMAIL"] }, { field: "contactEmail", op: "domain_any", values: ["alpha.example"] }] }, actions: [{ type: "ADD_TAGS", tags: ["per-mail"] }] });
    fake.deliver({ from: { address: "anna@alpha.example", name: "Anna Albrecht" }, subject: "Neues Problem", html: "<p>Hallo</p>" });
    expect((await syncMailbox()).counts).toMatchObject({ tickets: 1 });
    await drain();
    const created = await prisma.ticket.findFirstOrThrow({ where: { subject: "Neues Problem" }, include: { tags: { include: { tag: true } } } });
    expect(created.tags.map((t) => t.tag.name)).toEqual(["per-mail"]);

    await reminderRule(true);
    await waitingTicket();
    disableMail();
    expect(await processTimeRules()).toEqual({ skipped: 1 });
    const skipped = await prisma.automationRuleExecution.findFirstOrThrow({ where: { trigger: "TIME_ELAPSED" } });
    expect(JSON.stringify(skipped.summary)).toContain("nicht eingerichtet");
  });
});

describe("Regeln: Verwaltung und Berechtigungen", () => {
  it("nur Administratoren; Sortieren, Duplizieren (ausgeschaltet, ohne Freigaben) und Löschen werden protokolliert", async () => {
    await expect(listRules(f.agentCtx)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(newRule(f.agentCtx, { name: "Regel X", trigger: "TICKET_CREATED", actions: [{ type: "ADD_TAGS", tags: ["x"] }] })).rejects.toBeInstanceOf(ForbiddenError);
    const a = await newRule(f.adminCtx, { name: "Regel A", trigger: "TICKET_CREATED", actions: [{ type: "ADD_TAGS", tags: ["a"] }] });
    const b = await newRule(f.adminCtx, { name: "Regel B", trigger: "TIME_ELAPSED", triggerConfig: { time: { kind: "NO_ACTIVITY", amount: 2, unit: "DAYS" } }, actions: [{ type: "ADD_TAGS", tags: ["b"] }], allowCustomerEmail: true });
    await reorderRules(f.adminCtx, [b.id, a.id]);
    expect((await listRules(f.adminCtx)).map((r) => r.name)).toEqual(["Regel B", "Regel A"]);
    await expect(reorderRules(f.adminCtx, [a.id])).rejects.toBeInstanceOf(ValidationError);
    const copy = await duplicateRule(f.adminCtx, b.id);
    expect((await listRules(f.adminCtx)).map((r) => [r.name, r.isActive, r.allowCustomerEmail])).toEqual([
      ["Regel B", true, true],
      ["Regel B (Kopie)", false, false],
      ["Regel A", true, false],
    ]);
    await deleteRule(f.adminCtx, copy.id);
    expect(await prisma.auditLog.count({ where: { action: { in: ["rule.create", "rule.reorder", "rule.delete"] } } })).toBe(5);
    await expect(updateRule(f.adminCtx, a.id, { actions: [{ type: "EMAIL_CUSTOMER", templateId: "x" }] })).rejects.toThrow(/nur bei zeitbasierten Regeln/);
  });
});

describe("Makros", () => {
  const macro = (ctx: Ctx, input: object) => createMacro(ctx, macroSchema.parse(input));

  it("wendet Feldänderungen als einen protokollierten Vorgang an und liefert den Text nur als Entwurf", async () => {
    const tpl = await prisma.replyTemplate.create({ data: { name: "Rückfrage", bodyHtml: "<p>Hallo {{contact.name}}, bitte senden Sie uns einen Screenshot. {{agent.name}}</p>" } });
    const m = await macro(f.adminCtx, { name: "Rückfrage Screenshot", shared: true, actions: { text: { kind: "PUBLIC_REPLY", templateId: tpl.id }, status: "PENDING", priority: "HIGH", addTags: ["screenshot"], assignee: { mode: "ME" } } });
    const t = await ticket(f.agentCtx);
    const before = await prisma.comment.count({ where: { ticketId: t.id } });
    const result = await applyMacro(f.agentCtx, String(t.number), m.id);
    expect(result).toMatchObject({ macro: { name: "Rückfrage Screenshot" }, undoComplete: false, draft: { kind: "PUBLIC_REPLY" } });
    expect(result.changed.sort()).toEqual(["assigneeId", "priority", "status", "tags"]);
    expect(result.draft!.html).toContain("Hallo Anna Albrecht");
    expect(result.draft!.html).toContain("Ben Agent");
    // Nichts gesendet, keine Nachricht angelegt.
    expect(await prisma.comment.count({ where: { ticketId: t.id } })).toBe(before);
    const detail = await getTicket(f.adminCtx, t.id);
    expect(detail).toMatchObject({ status: "PENDING", priority: "HIGH", tags: ["screenshot"], assignee: { id: f.agent.id } });
    const logs = await prisma.auditLog.findMany({ where: { ticketId: t.id, action: "ticket.update" } });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ actorUserId: f.agent.id, metadata: { source: "macro", macroName: "Rückfrage Screenshot" } });
    // „Rückgängig“: alles außer „Neu“ (ein geöffnetes Ticket wird nicht wieder neu).
    expect(result.undo).toEqual({ priority: "NORMAL", tags: [], assigneeId: null });
    await updateTicket(f.agentCtx, t.id, result.undo!);
    expect(await getTicket(f.adminCtx, t.id)).toMatchObject({ priority: "NORMAL", tags: [], assignee: null, status: "PENDING" });

    // Nur Text: ein Eintrag „macro.apply“.
    const textOnly = await macro(f.agentCtx, { name: "Notiz", actions: { text: { kind: "INTERNAL_NOTE", bodyHtml: "<p>Geprüft für {{ticket.subject}}</p>" } } });
    const textResult = await applyMacro(f.agentCtx, t.id, textOnly.id);
    expect(textResult).toMatchObject({ changed: [], undo: null, draft: { kind: "INTERNAL_NOTE", html: "<p>Geprüft für Lieferscheindruck verschoben</p>" } });
    expect(await prisma.auditLog.count({ where: { ticketId: t.id, action: "macro.apply" } })).toBe(1);
  });

  it("persönliche Makros sieht nur ihr Besitzer; geteilte pflegen nur Administratoren", async () => {
    await expect(macro(f.agentCtx, { name: "Geteilt", shared: true, actions: { priority: "LOW" } })).rejects.toBeInstanceOf(ForbiddenError);
    const own = await macro(f.agentCtx, { name: "Meins", actions: { priority: "LOW" } });
    const shared = await macro(f.adminCtx, { name: "Für alle", shared: true, actions: { priority: "HIGH" } });
    const adminOwn = await macro(f.adminCtx, { name: "Admin privat", actions: { priority: "URGENT" } });
    expect((await listMacros(f.agentCtx)).map((m) => [m.name, m.shared, m.canEdit])).toEqual([
      ["Für alle", true, false],
      ["Meins", false, true],
    ]);
    await expect(updateMacro(f.agentCtx, shared.id, { name: "Umbenannt" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(deleteMacro(f.agentCtx, adminOwn.id)).rejects.toBeInstanceOf(NotFoundError);
    const t = await ticket(f.agentCtx);
    await expect(applyMacro(f.agentCtx, t.id, adminOwn.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(applyMacro(f.restrictedCtx, (await ticket(f.agentCtx, { organizationId: f.orgB.id, contactId: f.contactB.id })).id, own.id)).rejects.toBeInstanceOf(NotFoundError);
    await updateMacro(f.agentCtx, own.id, { isActive: false });
    await expect(applyMacro(f.agentCtx, t.id, own.id)).rejects.toBeInstanceOf(NotFoundError);
    await deleteMacro(f.adminCtx, shared.id);
    expect(await prisma.auditLog.count({ where: { action: { in: ["macro.create", "macro.update", "macro.delete"] } } })).toBe(5);
  });

  it("Massenanwendung: Feldänderungen je Ticket, Texte werden ausgelassen, Fehler einzelner Tickets blockieren nicht", async () => {
    const m = await macro(f.adminCtx, { name: "Warten", shared: true, actions: { status: "PENDING", text: { kind: "PUBLIC_REPLY", bodyHtml: "<p>Wir warten.</p>" } } });
    const a = await ticket(f.agentCtx);
    const b = await ticket(f.agentCtx);
    await updateTicket(f.adminCtx, b.id, { status: "CLOSED" });
    const result = await bulkApplyMacro(f.agentCtx, { macroId: m.id, ticketIds: [a.id, b.id] });
    expect(result).toMatchObject({ updated: 1, textSkipped: true });
    expect(result.skipped[0]!.reason).toMatch(/geschlossen/);
    expect((await getTicket(f.adminCtx, a.id)).status).toBe("PENDING");
    expect(await prisma.comment.count({ where: { ticketId: a.id } })).toBe(1);
  });
});
