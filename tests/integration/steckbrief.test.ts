import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";
import { GET as configRoute } from "@/app/api/agent/v1/config/route";
import { POST as enrollRoute } from "@/app/api/agent/v1/enroll/route";
import { POST as inventoryRoute } from "@/app/api/agent/v1/inventory/route";
import { POST as resultsRoute } from "@/app/api/agent/v1/results/route";
import { prisma } from "@/lib/db";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { createTicketSchema } from "@/modules/tickets/schemas";
import { createTicket } from "@/modules/tickets/service";
import { resetEnrollFailures } from "@/modules/monitoring/agent-api";
import { createAgent } from "@/modules/monitoring/admin";
import { diagnosisFindings, getOrganizationDiagnosis, requestDiagnosis } from "@/modules/monitoring/diagnosis";
import { inventorySchema } from "@/modules/monitoring/schemas";
import { isKeeperUrl, vaultLinkSchema } from "@/modules/vault/schemas";
import { createVaultLink, deleteVaultLink, listVaultLinks, openVaultLink } from "@/modules/vault/service";
import { seedFixtures, type Fixtures } from "./helpers";

let f: Fixtures;
beforeEach(async () => {
  f = await seedFixtures();
  resetEnrollFailures();
});

type Route = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
async function call(route: Route, options: { body?: unknown; token?: string; rawBody?: string } = {}) {
  const headers: Record<string, string> = {};
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.body !== undefined || options.rawBody) headers["content-type"] = "application/json";
  const req = new NextRequest("http://localhost:3000/api/agent/v1/x", { method: options.body !== undefined || options.rawBody ? "POST" : "GET", headers, body: options.rawBody ?? (options.body !== undefined ? JSON.stringify(options.body) : undefined) });
  const res = await route(req, { params: Promise.resolve({}) });
  const text = await res.text();
  return { status: res.status, json: text ? (JSON.parse(text) as Record<string, any>) : null }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

async function enrolledAgent(organizationId = f.orgA.id) {
  const created = await createAgent(f.adminCtx, { organizationId, name: "SAP-Server" });
  const res = await call(enrollRoute as Route, { body: { code: created.enrollment.code, hostname: "sap01", version: "1.1.0", os: "windows/amd64" } });
  expect(res.status).toBe(200);
  return { id: created.agent.id, token: res.json!.token as string };
}

const sampleInventory = () => ({
  collectedAt: new Date().toISOString(),
  hostname: "SAP01",
  os: { name: "Windows Server 2022 Standard", version: "21H2", build: "20348.2582", arch: "amd64" },
  uptimeSeconds: 864_000,
  cpuCount: 8,
  memory: { totalMb: 65_536, freeMb: 20_000 },
  disks: [
    { mount: "C:\\", totalMb: 102_400, freeMb: 5_000 },
    { mount: "D:\\", totalMb: 512_000, freeMb: 300_000 },
  ],
  services: [
    { name: "MSSQLSERVER", displayName: "SQL Server (MSSQLSERVER)", state: "running", startType: "auto" },
    { name: "B1ServerTools", displayName: "SAP Business One Server Tools", state: "stopped", startType: "auto" },
  ],
  software: [
    { name: "SAP Business One Server", version: "10.00.250", publisher: "SAP" },
    { name: "Microsoft SQL Server 2019", version: "15.0.4385.2", publisher: "Microsoft Corporation" },
  ],
});

describe("Systemdiagnose", () => {
  it("Agent meldet die Diagnose; Mitarbeiter sehen sie mit Auffälligkeiten; fremde Kunden nicht", async () => {
    const agent = await enrolledAgent();
    const res = await call(inventoryRoute as Route, { token: agent.token, body: sampleInventory() });
    expect(res.status).toBe(200);

    const view = await getOrganizationDiagnosis(f.agentCtx, f.orgA.id);
    expect(view.agents).toHaveLength(1);
    const a = view.agents[0]!;
    expect(a.inventory?.software.map((s) => s.version)).toContain("10.00.250");
    expect(a.findings.map((x) => x.text)).toEqual(expect.arrayContaining([expect.stringContaining("C:\\: nur noch 5 % frei"), expect.stringContaining("SAP Business One Server Tools")]));
    expect(a.pending).toBe(false);

    // Kunde ohne Zugriff (beschränkter Mitarbeiter sieht nur Alpha).
    await expect(getOrganizationDiagnosis(f.restrictedCtx, f.orgB.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("„Aktualisieren“: Anforderung erreicht den Agenten über Prüfliste und Ergebnis-Antwort, bis er liefert", async () => {
    const agent = await enrolledAgent();
    expect((await call(configRoute as Route, { token: agent.token })).json!.inventoryRequested).toBe(false);
    const requested = await requestDiagnosis(f.agentCtx, agent.id);
    expect(requested.agents[0]!.pending).toBe(true);
    expect((await call(configRoute as Route, { token: agent.token })).json).toMatchObject({ inventoryRequested: true, inventoryIntervalSeconds: 21_600 });
    expect((await call(resultsRoute as Route, { token: agent.token, body: { results: [] } })).json!.inventoryRequested).toBe(true);

    await new Promise((r) => setTimeout(r, 5));
    expect((await call(inventoryRoute as Route, { token: agent.token, body: sampleInventory() })).status).toBe(200);
    expect((await call(resultsRoute as Route, { token: agent.token, body: { results: [] } })).json!.inventoryRequested).toBe(false);
    expect((await getOrganizationDiagnosis(f.agentCtx, f.orgA.id)).agents[0]!.pending).toBe(false);
    expect(await prisma.auditLog.count({ where: { action: "monitoring.diagnosis_request" } })).toBe(1);

    // Agent eines fremden Kunden: für den beschränkten Mitarbeiter nicht vorhanden.
    const other = await enrolledAgent(f.orgB.id);
    await expect(requestDiagnosis(f.restrictedCtx, other.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("nicht vertrauenswürdige Diagnose: ohne Schlüssel 401, zu groß bzw. zu viele Einträge abgelehnt, Steuerzeichen entfernt", async () => {
    const agent = await enrolledAgent();
    expect((await call(inventoryRoute as Route, { body: sampleInventory() })).status).toBe(401);
    const tooMany = { ...sampleInventory(), services: Array.from({ length: 81 }, (_, i) => ({ name: `S${i}`, state: "running" })) };
    expect((await call(inventoryRoute as Route, { token: agent.token, body: tooMany })).status).toBe(400);
    const dirty = { ...sampleInventory(), hostname: "SAP\u000001\u001b[31m", extra: "ignoriert" };
    expect((await call(inventoryRoute as Route, { token: agent.token, body: dirty })).status).toBe(200);
    const stored = await prisma.monitorAgent.findUniqueOrThrow({ where: { id: agent.id } });
    expect((stored.inventory as { hostname: string }).hostname).not.toMatch(/[\u0000-\u001f]/);
    expect(stored.inventory).not.toHaveProperty("extra");
  });

  it("Auffälligkeiten", () => {
    const inv = inventorySchema.parse(sampleInventory());
    expect(diagnosisFindings(inv)).toHaveLength(2);
    expect(diagnosisFindings({ ...inv, disks: [], services: [] })).toEqual([]);
  });
});

describe("Keeper-Verweise", () => {
  it("nur Keeper-Links; Pflege mit customer.write; Öffnen wird protokolliert", async () => {
    expect(isKeeperUrl("https://keepersecurity.eu/vault/#detail/AbC")).toBe(true);
    expect(isKeeperUrl("https://keepersecurity.com/vault/")).toBe(true);
    for (const bad of ["http://keepersecurity.eu/vault", "https://keepersecurity.eu.evil.example/", "https://evil.example/?keepersecurity.eu", "javascript:alert(1)", "https://user:pw@keepersecurity.eu/"]) expect(isKeeperUrl(bad)).toBe(false);
    expect(() => vaultLinkSchema.parse({ label: "SQL", url: "Passwort123!" })).toThrow();

    const list = await createVaultLink(f.agentCtx, f.orgA.id, vaultLinkSchema.parse({ label: "SAP B1 Server", url: "https://keepersecurity.eu/vault/#detail/AbC123" }));
    expect(list.links).toHaveLength(1);
    const link = list.links[0]!;

    // Lesen im Kundenumfang; fremde Kunden: nicht vorhanden; ohne Mitarbeiterkonto (z. B. Kundenportal): kein Zugriff.
    expect((await listVaultLinks(f.restrictedCtx, f.orgA.id)).links).toHaveLength(1);
    await expect(listVaultLinks(f.restrictedCtx, f.orgB.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(createVaultLink(f.restrictedCtx, f.orgB.id, vaultLinkSchema.parse({ label: "x", url: "https://keepersecurity.eu/x" }))).rejects.toBeInstanceOf(NotFoundError);
    await expect(listVaultLinks({ actorType: "CONTACT", user: null, scope: { kind: "restricted", organizationIds: [f.orgA.id] } }, f.orgA.id)).rejects.toThrow();

    const ticket = await createTicket(f.agentCtx, createTicketSchema.parse({ subject: "Test", descriptionHtml: "<p>x</p>", organizationId: f.orgA.id }));
    expect(await openVaultLink(f.agentCtx, f.orgA.id, link.id, ticket.id)).toEqual({ url: link.url });
    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: "vault_link.open" } });
    expect(entry.metadata).toMatchObject({ label: "SAP B1 Server", ticketNumber: ticket.number });
    expect(entry.actorUserId).toBe(f.agent.id);

    await deleteVaultLink(f.agentCtx, f.orgA.id, link.id);
    expect((await listVaultLinks(f.agentCtx, f.orgA.id)).links).toEqual([]);
  });

  it("höchstens 30 Verweise je Kunde", async () => {
    for (let i = 0; i < 30; i++) await createVaultLink(f.agentCtx, f.orgA.id, vaultLinkSchema.parse({ label: `L${i}`, url: `https://keepersecurity.eu/vault/#detail/${i}` }));
    await expect(createVaultLink(f.agentCtx, f.orgA.id, vaultLinkSchema.parse({ label: "zu viel", url: "https://keepersecurity.eu/x" }))).rejects.toBeInstanceOf(ValidationError);
  });
});
