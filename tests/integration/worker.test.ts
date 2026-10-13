import { spawn } from "node:child_process";
import { Queue, QueueEvents, Worker } from "bullmq";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { createCommentSchema, createTicketSchema } from "@/modules/tickets/schemas";
import { addComment, createTicket, getTicket, getTimeline, updateTicket } from "@/modules/tickets/service";
import { autoCloseSolved, dispatchOutbox, housekeeping, processFollowUps, scanSla } from "@/worker/jobs";
import { JOBS } from "@/worker/jobs";
import { redisConnection } from "@/worker/queue";
import { ensureSchedulers } from "@/worker/schedulers";
import { html, seedFixtures, type Fixtures } from "./helpers";

let f: Fixtures;
const input = (overrides: object = {}) => createTicketSchema.parse({ subject: "Worker-Test", descriptionHtml: html("Inhalt"), organizationId: f.orgA.id, ...overrides });
const notifications = (userId: string) => prisma.notification.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });

beforeEach(async () => {
  f = await seedFixtures();
});

describe("Outbox", () => {
  it("benachrichtigt bei Zuweisung durch andere – nicht bei Selbstzuweisung – und verarbeitet jedes Ereignis genau einmal", async () => {
    await createTicket(f.adminCtx, input({ assigneeId: f.agent.id })); // Admin weist Agent zu
    await createTicket(f.agentCtx, input({ assigneeId: f.agent.id })); // Selbstzuweisung
    const first = await dispatchOutbox();
    expect(first.failed).toBe(0);
    expect(first.processed).toBeGreaterThanOrEqual(4);
    expect((await notifications(f.agent.id)).map((n) => n.type)).toEqual(["TICKET_ASSIGNED"]);

    expect((await dispatchOutbox()).processed).toBe(0);
    expect(await notifications(f.agent.id)).toHaveLength(1);
    expect(await prisma.outboxEvent.count({ where: { processedAt: null } })).toBe(0);
  });

  it("läuft auch über BullMQ und Redis (Queue → Worker → Job)", async () => {
    await createTicket(f.adminCtx, input({ assigneeId: f.agent.id }));
    const connection = redisConnection(process.env.REDIS_URL!);
    const name = `sd-test-${Date.now()}`;
    const queue = new Queue(name, { connection });
    const events = new QueueEvents(name, { connection });
    const worker = new Worker(name, async () => dispatchOutbox(), { connection });
    try {
      await events.waitUntilReady();
      const job = await queue.add("outbox.dispatch", {});
      const result = (await job.waitUntilFinished(events, 15_000)) as { processed: number; failed: number };
      expect(result.failed).toBe(0);
      expect(result.processed).toBeGreaterThan(0);
      expect(await notifications(f.agent.id)).toHaveLength(1);
    } finally {
      await worker.close();
      await events.close();
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });
});

describe("Zeitpläne der Hintergrundjobs", () => {
  it("werden vollständig angelegt und nach einem Datenverlust in Redis wiederhergestellt", async () => {
    const connection = redisConnection(process.env.REDIS_URL!);
    const queue = new Queue(`sd-test-schedulers-${Date.now()}`, { connection });
    const all = Object.keys(JOBS).sort();
    try {
      expect((await ensureSchedulers(queue)).sort()).toEqual(all);
      expect(await queue.getJobSchedulersCount()).toBe(all.length);
      const before = (await queue.getJobSchedulers(0, -1)).find((s) => s.key === "sla.scan");
      expect(before?.every).toBe(JOBS["sla.scan"].everyMs);

      // Vorhandene Zeitpläne bleiben unangetastet (kein Zurücksetzen des Takts bei jeder Prüfung).
      expect(await ensureSchedulers(queue)).toEqual([]);
      const after = (await queue.getJobSchedulers(0, -1)).find((s) => s.key === "sla.scan");
      expect(after?.next).toBe(before?.next);

      // Einzelner Zeitplan fehlt → nur dieser wird neu angelegt.
      await queue.removeJobScheduler("sla.scan");
      expect(await ensureSchedulers(queue)).toEqual(["sla.scan"]);

      // Geändertes Intervall in der Konfiguration (z. B. MAIL_SYNC_INTERVAL_SECONDS): Der Zeitplan wird angepasst.
      await queue.upsertJobScheduler("mail.sync", { every: 30_000 }, { name: "mail.sync" });
      expect(await ensureSchedulers(queue)).toEqual([]);
      expect((await queue.getJobSchedulers(0, -1)).find((s) => s.key === "mail.sync")?.every).toBe(JOBS["mail.sync"].everyMs);

      // Redis hat alle Daten der Queue verloren (z. B. Neustart ohne Persistenz).
      await queue.obliterate({ force: true });
      expect(await queue.getJobSchedulersCount()).toBe(0);
      expect((await ensureSchedulers(queue)).sort()).toEqual(all);
      expect(await queue.getJobSchedulersCount()).toBe(all.length);
    } finally {
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });
});

describe("Worker-Prozess ohne Redis", () => {
  it("beendet sich nach begrenzter Wartezeit mit klarer Meldung, statt scheinbar gesund weiterzulaufen", async () => {
    const child = spawn(process.execPath, ["--import", "tsx", "src/worker/main.ts"], {
      // Port 1 ist geschlossen: Die Verbindung wird abgelehnt, wie bei falscher Adresse.
      env: { ...process.env, REDIS_URL: "redis://127.0.0.1:1", WORKER_REDIS_TIMEOUT_MS: "1500", LOG_LEVEL: "info" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    const code = await new Promise<number | null>((resolve) => child.on("exit", resolve));
    expect(code).toBe(1);
    expect(output).toContain("Worker konnte nicht gestartet werden");
    expect(output).toMatch(/Redis ist nach \d+ s nicht erreichbar/);
    expect(output).not.toContain("Worker gestartet");
  }, 30_000);
});

describe("Wiedervorlagen", () => {
  it("öffnet zurückgestellte Tickets bei Fälligkeit und benachrichtigt genau einmal", async () => {
    const { id } = await createTicket(f.agentCtx, input({ assigneeId: f.agent.id }));
    await updateTicket(f.agentCtx, id, { status: "ON_HOLD", followUpAt: "2030-01-10T08:00:00Z", followUpNote: "Hotfix prüfen" });

    expect(await processFollowUps(new Date("2030-01-09T08:00:00Z"))).toBe(0); // noch nicht fällig
    expect(await processFollowUps(new Date("2030-01-10T08:01:00Z"))).toBe(1);
    const t = await getTicket(f.agentCtx, id);
    expect(t.status).toBe("OPEN");
    expect(t.followUpAt).not.toBeNull(); // bleibt sichtbar, bis der Mitarbeiter sie abhakt
    expect(await notifications(f.agent.id)).toMatchObject([{ type: "FOLLOW_UP_DUE", body: "Hotfix prüfen" }]);
    expect((await getTimeline(f.agentCtx, id)).events.map((e) => e.action)).toContain("ticket.followup_due");

    expect(await processFollowUps(new Date("2030-01-10T09:00:00Z"))).toBe(0); // idempotent
    expect(await notifications(f.agent.id)).toHaveLength(1);
  });

  it("informiert bei nicht zugewiesenen Tickets die Administratoren", async () => {
    const { id } = await createTicket(f.agentCtx, input());
    await updateTicket(f.agentCtx, id, { followUpAt: "2030-01-10T08:00:00Z" });
    await processFollowUps(new Date("2030-01-11T08:00:00Z"));
    expect(await notifications(f.admin.id)).toHaveLength(1);
    expect(await notifications(f.agent.id)).toHaveLength(0);
  });
});

describe("SLA-Überwachung", () => {
  // Montag, 14.10.2030, 09:00 Uhr Ortszeit; NORMAL: Reaktion bis 13:00, Lösung bis Mi 15:00
  const CREATED = new Date("2030-10-14T07:00:00Z");

  it("meldet gefährdete und verletzte Fristen jeweils einmal", async () => {
    const { id } = await createTicket(f.agentCtx, input({ assigneeId: f.agent.id }), CREATED);
    expect(await scanSla(new Date("2030-10-14T08:00:00Z"))).toEqual({ atRisk: 0, breached: 0 });
    expect(await scanSla(new Date("2030-10-14T10:30:00Z"))).toEqual({ atRisk: 1, breached: 0 }); // 30 min vor Reaktionsfrist
    expect(await scanSla(new Date("2030-10-14T10:40:00Z"))).toEqual({ atRisk: 0, breached: 0 }); // kein Duplikat
    expect(await scanSla(new Date("2030-10-14T11:05:00Z"))).toEqual({ atRisk: 0, breached: 1 });

    await addComment(f.agentCtx, id, createCommentSchema.parse({ kind: "PUBLIC_REPLY", bodyHtml: html("Antwort") }), new Date("2030-10-14T11:10:00Z"));
    expect(await scanSla(new Date("2030-10-14T11:15:00Z"))).toEqual({ atRisk: 0, breached: 0 }); // Reaktion erfolgt, Lösung noch fern
    expect((await notifications(f.agent.id)).map((n) => n.type)).toEqual(["SLA_AT_RISK", "SLA_BREACHED"]);
  });

  it("ignoriert pausierte und gelöste Tickets", async () => {
    const pending = await createTicket(f.agentCtx, input({ assigneeId: f.agent.id }), CREATED);
    await addComment(f.agentCtx, pending.id, createCommentSchema.parse({ kind: "PUBLIC_REPLY", bodyHtml: html("Rückfrage"), setStatus: "PENDING" }), new Date("2030-10-14T07:30:00Z"));
    expect(await scanSla(new Date("2030-11-14T12:00:00Z"))).toEqual({ atRisk: 0, breached: 0 });
  });
});

describe("Automatisches Schließen und Aufräumen", () => {
  it("schließt gelöste Tickets erst nach Ablauf der Frist", async () => {
    const { id } = await createTicket(f.agentCtx, input());
    await updateTicket(f.agentCtx, id, { status: "SOLVED" }, new Date("2030-03-01T10:00:00Z"));
    expect(await autoCloseSolved(new Date("2030-03-10T10:00:00Z"), 14)).toBe(0);
    expect(await autoCloseSolved(new Date("2030-03-16T10:00:00Z"), 0)).toBe(0); // abgeschaltet
    expect(await autoCloseSolved(new Date("2030-03-16T10:00:00Z"), 14)).toBe(1);
    const t = await getTicket(f.agentCtx, id);
    expect(t.status).toBe("CLOSED");
    expect((await getTimeline(f.agentCtx, id)).events.at(-1)).toMatchObject({ action: "ticket.auto_close", actorName: "System" });
  });

  it("entfernt abgelaufene Sitzungen und alte Outbox-Ereignisse", async () => {
    await prisma.session.create({ data: { tokenHash: "abgelaufen", userId: f.agent.id, authMethod: "DEV", expiresAt: new Date(Date.now() - 1000) } });
    await prisma.session.create({ data: { tokenHash: "gueltig", userId: f.agent.id, authMethod: "DEV", expiresAt: new Date(Date.now() + 3_600_000) } });
    await prisma.outboxEvent.create({ data: { type: "ticket.updated", aggregateType: "ticket", aggregateId: "x", payload: {}, processedAt: new Date(Date.now() - 40 * 86_400_000) } });
    const result = await housekeeping();
    expect(result).toMatchObject({ sessions: 1, outbox: 1 });
    expect(await prisma.session.count()).toBe(1);
  });
});
