import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";
import { DELETE as revokeRoute } from "@/app/api/v1/admin/api-tokens/[id]/route";
import { POST as mcpRoute, GET as mcpGet } from "@/app/api/mcp/route";
import { prisma } from "@/lib/db";
import { createApiToken, MCP_RATE_LIMIT_PER_MINUTE, revokeApiToken } from "@/modules/mcp/tokens";
import { createTicketSchema } from "@/modules/tickets/schemas";
import { addComment, createTicket } from "@/modules/tickets/service";
import { html, seedFixtures, type Fixtures } from "./helpers";

let f: Fixtures;

beforeEach(async () => {
  f = await seedFixtures();
});

type Rpc = { jsonrpc: "2.0"; id: number | string | null; result?: any; error?: { code: number; message: string } }; // eslint-disable-line @typescript-eslint/no-explicit-any

async function post(token: string | null, body: unknown, headers: Record<string, string> = {}) {
  const req = new NextRequest("http://localhost:3000/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const res = await mcpRoute(req);
  const text = await res.text();
  return { status: res.status, headers: res.headers, json: text ? (JSON.parse(text) as Rpc | Rpc[]) : null };
}

let nextId = 1;
async function call(token: string, name: string, args: Record<string, unknown> = {}) {
  const res = await post(token, { jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } });
  expect(res.status).toBe(200);
  const rpc = res.json as Rpc;
  return { rpc, text: rpc.result?.content?.[0]?.text as string | undefined, isError: rpc.result?.isError as boolean | undefined };
}

const ticket = (organizationId: string, subject: string, text = "Beschreibung") =>
  createTicket(f.adminCtx, createTicketSchema.parse({ subject, descriptionHtml: html(text), organizationId }));

describe("MCP-Zugang", () => {
  it("initialize, tools/list je Umfang, Benachrichtigung mit 202", async () => {
    const { token } = await createApiToken(f.adminCtx, { name: "Grok", scope: "READ", validDays: 90 });
    expect(token).toMatch(/^sdm1\.[a-z0-9]+\.[A-Za-z0-9_-]{43}$/);
    const stored = await prisma.apiToken.findFirstOrThrow();
    expect(JSON.stringify(stored)).not.toContain(token.split(".")[2]);

    const init = await post(token, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
    expect((init.json as Rpc).result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "xperteer-servicedesk" } });
    const older = await post(token, { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } });
    expect((older.json as Rpc).result.protocolVersion).toBe("2025-06-18");

    expect((await post(token, { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);

    const list = await post(token, { jsonrpc: "2.0", id: 3, method: "tools/list" });
    const names = (list.json as Rpc).result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(["tickets_suchen", "ticket_lesen", "kunden_suchen", "kunde_lesen", "wissen_suchen", "wissensartikel_lesen"]);
    expect((list.json as Rpc).result.tools[0].inputSchema).toMatchObject({ type: "object" });

    const { token: writer } = await createApiToken(f.adminCtx, { name: "Grok schreibend", scope: "READ_NOTES", validDays: null });
    const all = await post(writer, { jsonrpc: "2.0", id: 4, method: "tools/list" });
    expect((all.json as Rpc).result.tools.map((t: { name: string }) => t.name)).toEqual(expect.arrayContaining(["interne_notiz_anlegen", "ticket_anlegen"]));

    const unknown = await post(token, { jsonrpc: "2.0", id: 5, method: "resources/list" });
    expect((unknown.json as Rpc).error?.code).toBe(-32601);
    expect((await mcpGet()).status).toBe(405);
  });

  it("ohne, mit falschem, abgelaufenem oder widerrufenem Token: 401; Benutzer deaktiviert: 401", async () => {
    expect((await post(null, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
    expect((await post("sdm1.abc.def", { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
    const { token, apiToken } = await createApiToken(f.adminCtx, { name: "Grok", scope: "READ", validDays: 1 });
    const res = await post(token, { jsonrpc: "2.0", id: 1, method: "ping" });
    expect(res.status).toBe(200);
    expect((res.json as Rpc).result).toEqual({});
    // Falsches Geheimnis bei richtiger ID
    expect((await post(token.slice(0, -2) + "xx", { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);

    await prisma.apiToken.update({ where: { id: apiToken.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const expired = await post(token, { jsonrpc: "2.0", id: 1, method: "ping" });
    expect(expired.status).toBe(401);
    expect(expired.headers.get("www-authenticate")).toContain("Bearer");

    const second = await createApiToken(f.adminCtx, { name: "Grok 2", scope: "READ", validDays: 1 });
    await prisma.user.update({ where: { id: f.admin.id }, data: { isActive: false } });
    expect((await post(second.token, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
    await prisma.user.update({ where: { id: f.admin.id }, data: { isActive: true } });
    await revokeApiToken(f.adminCtx, second.apiToken.id);
    expect((await post(second.token, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);
    expect(await prisma.auditLog.count({ where: { action: { in: ["apitoken.create", "apitoken.revoke"] } } })).toBe(3);
  });

  it("Tickets suchen und lesen: nur öffentliche Nachrichten, keine internen Notizen; Audit je Abfrage", async () => {
    const t = await ticket(f.orgA.id, "Druck aus SAP B1 bricht ab", "Beim Drucken erscheint Fehler 4711.");
    await addComment(f.agentCtx, t.id, { kind: "INTERNAL_NOTE", bodyHtml: html("Zugang Server: admin / GEHEIM-INTERN"), attachmentIds: [] });
    await addComment(f.agentCtx, t.id, { kind: "PUBLIC_REPLY", bodyHtml: html("Bitte Druckertreiber aktualisieren."), attachmentIds: [] });
    const { token } = await createApiToken(f.adminCtx, { name: "Grok", scope: "READ", validDays: 90 });

    const found = await call(token, "tickets_suchen", { suchtext: "4711" });
    expect(found.isError).toBe(false);
    expect(found.text).toContain(`#${t.number}`);
    expect(found.text).toContain("Druck aus SAP B1 bricht ab");

    const read = await call(token, "ticket_lesen", { ticket: t.number });
    expect(read.text).toContain("Beim Drucken erscheint Fehler 4711.");
    expect(read.text).toContain("Bitte Druckertreiber aktualisieren.");
    expect(read.text).not.toContain("GEHEIM-INTERN");
    expect(read.text).toContain("Kunde: Alpha");

    const missing = await call(token, "ticket_lesen", { ticket: 999999 });
    expect(missing.isError).toBe(true);
    const invalid = await call(token, "ticket_lesen", { ticket: "drop table" });
    expect(invalid.isError).toBe(true);

    const reads = await prisma.auditLog.findMany({ where: { action: "mcp.read" } });
    expect(reads).toHaveLength(2);
    expect(reads[0]!.actorUserId).toBe(f.admin.id);
    expect(reads[0]!.metadata).toMatchObject({ tool: "tickets_suchen", viaApiToken: { name: "Grok" } });
  });

  it("Kunden mit „KI-Verarbeitung ausgeschaltet“ und außerhalb des Kundenumfangs sind unsichtbar", async () => {
    const a = await ticket(f.orgA.id, "Ticket bei Alpha");
    const b = await ticket(f.orgB.id, "Ticket bei Beta");
    await prisma.organization.update({ where: { id: f.orgB.id }, data: { aiProcessing: "DISABLED" } });
    const { token } = await createApiToken(f.adminCtx, { name: "Grok", scope: "READ_NOTES", validDays: 90 });

    const list = await call(token, "tickets_suchen", {});
    expect(list.text).toContain(`#${a.number}`);
    expect(list.text).not.toContain(`#${b.number}`);
    expect((await call(token, "ticket_lesen", { ticket: b.number })).isError).toBe(true);
    expect((await call(token, "kunden_suchen", {})).text).not.toContain("Beta");
    expect((await call(token, "kunde_lesen", { kunde_id: f.orgB.id })).isError).toBe(true);
    expect((await call(token, "interne_notiz_anlegen", { ticket: b.number, text: "x" })).isError).toBe(true);
    expect((await call(token, "ticket_anlegen", { kunde_id: f.orgB.id, betreff: "Neu bei Beta", beschreibung: "x" })).isError).toBe(true);

    // Eingeschränkter Benutzer: nur seine Kunden (Alpha), auch wenn Beta die KI wieder erlaubt.
    await prisma.organization.update({ where: { id: f.orgB.id }, data: { aiProcessing: "ALLOWED" } });
    const restrictedCtx = { ...f.restrictedCtx, user: { ...f.restrictedCtx.user!, role: "ADMIN" as const } };
    await prisma.user.update({ where: { id: f.restricted.id }, data: { role: "ADMIN" } });
    const { token: restrictedToken } = await createApiToken(restrictedCtx, { name: "Rita", scope: "READ", validDays: 90 });
    await prisma.user.update({ where: { id: f.restricted.id }, data: { role: "AGENT" } });
    const restrictedList = await call(restrictedToken, "tickets_suchen", {});
    expect(restrictedList.text).toContain(`#${a.number}`);
    expect(restrictedList.text).not.toContain(`#${b.number}`);
  });

  it("Schreiben nur mit Umfang READ_NOTES: interne Notiz und Ticket, nie E-Mail", async () => {
    const t = await ticket(f.orgA.id, "Lizenzserver startet nicht");
    const { token: reader } = await createApiToken(f.adminCtx, { name: "Leser", scope: "READ", validDays: 90 });
    const denied = await post(reader, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "interne_notiz_anlegen", arguments: { ticket: t.number, text: "x" } } });
    expect((denied.json as Rpc).error?.code).toBe(-32602);

    const { token } = await createApiToken(f.adminCtx, { name: "Grok", scope: "READ_NOTES", validDays: 90 });
    const note = await call(token, "interne_notiz_anlegen", { ticket: `#${t.number}`, text: "Vorschlag: Dienst neu starten.\n\nDanach prüfen." });
    expect(note.text).toBe(`Interne Notiz an Ticket #${t.number} gespeichert.`);
    const comment = await prisma.comment.findFirstOrThrow({ where: { ticketId: t.id, visibility: "INTERNAL" } });
    expect(comment.authorUserId).toBe(f.admin.id);
    expect(comment.bodyHtml).toContain("Über den MCP-Zugang „Grok“");
    expect(comment.bodyHtml).toContain("Vorschlag: Dienst neu starten.");

    const created = await call(token, "ticket_anlegen", { kunde_id: f.orgA.id, betreff: "Neuer Fall aus Grok", beschreibung: "<script>alert(1)</script> Text", ansprechpartner_id: f.contactA.id, prioritaet: "HIGH" });
    expect(created.text).toMatch(/^Ticket #\d+ angelegt\.$/);
    const newTicket = await prisma.ticket.findFirstOrThrow({ where: { subject: "Neuer Fall aus Grok" } });
    expect(newTicket).toMatchObject({ channel: "API", priority: "HIGH", contactId: f.contactA.id, createdById: f.admin.id });
    const firstComment = await prisma.comment.findFirstOrThrow({ where: { ticketId: newTicket.id } });
    expect(firstComment.bodyHtml).not.toContain("<script>");
    expect(await prisma.mailMessage.count()).toBe(0);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "ticket.create", entityId: newTicket.id } });
    expect(audit.metadata).toMatchObject({ viaApiToken: { name: "Grok" } });
  });

  it("Fremder Origin 403, ungültiges JSON -32700, Bündel, Ratenbegrenzung", async () => {
    const { token, apiToken } = await createApiToken(f.adminCtx, { name: "Grok", scope: "READ", validDays: 90 });
    expect((await post(token, { jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "https://evil.example" })).status).toBe(403);
    const bad = await post(token, "{kein json");
    expect(bad.status).toBe(400);
    expect((bad.json as Rpc).error?.code).toBe(-32700);
    const batch = await post(token, [{ jsonrpc: "2.0", id: "a", method: "ping" }, { jsonrpc: "2.0", method: "notifications/initialized" }, { foo: 1 }]);
    expect(batch.json).toEqual([
      { jsonrpc: "2.0", id: "a", result: {} },
      { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Ungültige JSON-RPC-Nachricht." } },
    ]);

    await prisma.apiToken.update({ where: { id: apiToken.id }, data: { rateWindowStart: new Date(), rateCount: MCP_RATE_LIMIT_PER_MINUTE } });
    expect((await post(token, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(429);
    const used = await prisma.apiToken.findUniqueOrThrow({ where: { id: apiToken.id } });
    expect(used.lastUsedAt).not.toBeNull();
  });

  it("Verwaltung: nur Administratoren; Widerruf über die API", async () => {
    await expect(createApiToken(f.agentCtx, { name: "x", scope: "READ", validDays: 1 })).rejects.toThrow();
    const { apiToken } = await createApiToken(f.adminCtx, { name: "Grok", scope: "READ", validDays: 1 });
    const res = await revokeRoute(new NextRequest(`http://localhost:3000/api/v1/admin/api-tokens/${apiToken.id}`, { method: "DELETE" }), { params: Promise.resolve({ id: apiToken.id }) });
    expect(res.status).toBe(401); // ohne Sitzung
  });
});
