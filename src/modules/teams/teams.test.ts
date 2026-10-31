import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Teams-Anbindung ohne Datenbank: Webhook-Prüfung, Inhalt der Karten und der Versand im Dienst mit gemockter Datenbank.
 * Die Integrationstests (echte Datenbank) folgen mit tests/integration/teams.test.ts.
 */

const state = vi.hoisted(() => ({
  settings: null as null | { enabled: boolean; webhookEncrypted: string | null },
  ticket: null as null | { number: number; subject: string; priority: string; channel: string; deletedAt: Date | null; organization: { name: string }; contact: { firstName: string | null; lastName: string } | null },
  updates: [] as unknown[],
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    teamsSettings: {
      findUnique: vi.fn(async () => state.settings),
      updateMany: vi.fn(async (args: unknown) => {
        state.updates.push(args);
        return { count: 1 };
      }),
    },
    ticket: { findUnique: vi.fn(async () => state.ticket) },
  },
}));
vi.mock("@/lib/env", () => ({ env: () => ({ APP_URL: "https://servicedesk.example" }) }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/secret-box", () => ({
  decryptSecret: (value: string) => value.replace(/^enc:/, ""),
  encryptSecret: (value: string) => `enc:${value}`,
  secretBoxConfigured: () => true,
}));
vi.mock("@/modules/audit/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/modules/auth/permissions", () => ({ assertCan: vi.fn() }));

import { testCard, newTicketCard } from "./card";
import { isAllowedWebhookUrl } from "./webhook";
import { notifyTeamsNewTicket } from "./service";

const WEBHOOK = "https://prod-12.westeurope.logic.azure.com:443/workflows/abc/triggers/manual/paths/invoke?sig=xyz";

describe("Webhook-Adressen", () => {
  it("lässt Workflow- und Kanal-Adressen von Microsoft zu", () => {
    expect(isAllowedWebhookUrl(WEBHOOK)).toBeNull();
    expect(isAllowedWebhookUrl("https://contoso.webhook.office.com/webhookb2/abc@def/IncomingWebhook/ghi/jkl")).toBeNull();
    expect(isAllowedWebhookUrl("https://outlook.office.com/webhook/abc")).toBeNull();
  });

  it("lehnt fremde Ziele, http, Zugangsdaten und Ports ab", () => {
    expect(isAllowedWebhookUrl("https://example.com/hook")).toMatch(/nicht von Microsoft Teams/);
    expect(isAllowedWebhookUrl("https://webhook.office.com.evil.example/x")).toMatch(/nicht von Microsoft Teams/);
    expect(isAllowedWebhookUrl("http://prod.logic.azure.com/x")).toMatch(/https/);
    expect(isAllowedWebhookUrl("https://user:pw@prod.logic.azure.com/x")).toMatch(/Zugangsdaten/);
    expect(isAllowedWebhookUrl("https://prod.logic.azure.com:8443/x")).toMatch(/Port/);
    expect(isAllowedWebhookUrl("kein link")).toMatch(/gültige Adresse/);
  });
});

describe("Karten", () => {
  it("neues Ticket: Nummer, Kunde, Ansprechpartner, Betreff, Priorität, Eingang und Link", () => {
    const card = newTicketCard({ number: 1042, subject: "Druck aus SAP B1 bricht ab", organization: "Müller GmbH", contact: "Anna Schmidt", priority: "HIGH", channel: "PORTAL", url: "https://servicedesk.example/tickets/1042" });
    const content = card.attachments[0]!.content as { body: { text?: string; facts?: { title: string; value: string }[] }[]; actions: { url: string }[] };
    expect(card.attachments[0]!.contentType).toBe("application/vnd.microsoft.card.adaptive");
    expect(content.body[0]!.text).toBe("Neues Ticket #1042");
    expect(content.body[1]!.facts).toEqual([
      { title: "Kunde", value: "Müller GmbH" },
      { title: "Von", value: "Anna Schmidt" },
      { title: "Betreff", value: "Druck aus SAP B1 bricht ab" },
      { title: "Priorität", value: "Hoch" },
      { title: "Eingang", value: "Kundenportal" },
    ]);
    expect(content.actions[0]!.url).toBe("https://servicedesk.example/tickets/1042");
  });

  it("Betreff: Steuerzeichen raus, Länge begrenzt, ohne Ansprechpartner keine Zeile „Von“", () => {
    const card = newTicketCard({ number: 7, subject: `Hilfe\u0000\n${"x".repeat(400)}`, organization: "Kunde", contact: null, priority: "NORMAL", channel: "EMAIL", url: "https://s.example/tickets/7" });
    const facts = (card.attachments[0]!.content as { body: { facts: { title: string; value: string }[] }[] }).body[1]!.facts;
    expect(facts.map((f) => f.title)).not.toContain("Von");
    const subject = facts.find((f) => f.title === "Betreff")!.value;
    expect(subject.startsWith("Hilfe ")).toBe(true);
    expect(subject.length).toBeLessThanOrEqual(160);
    expect(subject.endsWith("…")).toBe(true);
  });

  it("Testkarte verweist auf den ServiceDesk", () => {
    const card = testCard("https://servicedesk.example");
    expect((card.attachments[0]!.content as { actions: { url: string }[] }).actions[0]!.url).toBe("https://servicedesk.example");
  });
});

describe("Meldung bei neuen Tickets", () => {
  beforeEach(() => {
    state.updates = [];
    state.settings = { enabled: true, webhookEncrypted: `enc:${WEBHOOK}` };
    state.ticket = { number: 42, subject: "Lizenz abgelaufen", priority: "URGENT", channel: "EMAIL", deletedAt: null, organization: { name: "Acme AG" }, contact: { firstName: "Max", lastName: "Muster" } };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 202 })));
  });

  it("sendet genau eine Karte für ein E-Mail-Ticket und vermerkt den Erfolg", async () => {
    await expect(notifyTeamsNewTicket("t1")).resolves.toBe("sent");
    const fetchMock = vi.mocked(fetch);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(WEBHOOK);
    expect(init.redirect).toBe("error");
    expect(JSON.parse(init.body as string).type).toBe("message");
    expect(state.updates[0]).toMatchObject({ data: { lastError: null } });
  });

  it("Portal-Tickets werden gemeldet, andere Kanäle nicht", async () => {
    state.ticket!.channel = "PORTAL";
    await expect(notifyTeamsNewTicket("t1")).resolves.toBe("sent");
    state.ticket!.channel = "PHONE";
    await expect(notifyTeamsNewTicket("t2")).resolves.toBe("skipped");
    state.ticket!.channel = "MONITORING";
    await expect(notifyTeamsNewTicket("t3")).resolves.toBe("skipped");
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });

  it("ausgeschaltet, ohne Adresse oder im Papierkorb: keine Meldung", async () => {
    state.settings!.enabled = false;
    await expect(notifyTeamsNewTicket("t1")).resolves.toBe("skipped");
    state.settings = { enabled: true, webhookEncrypted: null };
    await expect(notifyTeamsNewTicket("t1")).resolves.toBe("skipped");
    state.settings = { enabled: true, webhookEncrypted: `enc:${WEBHOOK}` };
    state.ticket!.deletedAt = new Date();
    await expect(notifyTeamsNewTicket("t1")).resolves.toBe("skipped");
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("Teams lehnt ab: kein Wurf, verständlicher Fehler in der Verwaltung, Adresse nicht im Fehlertext", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
    await expect(notifyTeamsNewTicket("t1")).resolves.toBe("failed");
    const data = (state.updates[0] as { data: { lastError: string } }).data;
    expect(data.lastError).toMatch(/nicht \(mehr\) vorhanden/);
    expect(data.lastError).not.toContain("sig=");
  });

  it("Netzwerkfehler und Zeitüberschreitung: ebenfalls kein Wurf", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    await expect(notifyTeamsNewTicket("t1")).resolves.toBe("failed");
    expect((state.updates[0] as { data: { lastError: string } }).data.lastError).toMatch(/Keine Verbindung/);
  });
});
