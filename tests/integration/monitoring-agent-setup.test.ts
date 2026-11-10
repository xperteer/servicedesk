import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as configRoute } from "@/app/api/agent/v1/config/route";
import { GET as downloadRoute } from "@/app/api/agent/v1/download/[file]/route";
import { POST as enrollRoute } from "@/app/api/agent/v1/enroll/route";
import { prisma } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { createEnrollKey, getMonitoringAdmin, revokeEnrollKey, updateAgent, updateMonitorSettings } from "@/modules/monitoring/admin";
import { resetEnrollFailures } from "@/modules/monitoring/agent-api";
import { resetAgentManifestCache } from "@/modules/monitoring/agent-files";
import { createEnrollKeySchema } from "@/modules/monitoring/schemas";
import { seedFixtures, type Fixtures } from "./helpers";

/**
 * Einfache Installation des Agenten: Einrichtungsschlüssel je Kunde (mehrere Rechner), Download der Programmdatei
 * und das Angebot der automatischen Aktualisierung in der Prüfliste.
 */

let f: Fixtures;
const exe = Buffer.from("MZ-windows-agent-1.3.0");
const linux = Buffer.from("ELF-linux-agent-1.3.0");
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

beforeAll(() => {
  const dir = mkdtempSync(path.join(tmpdir(), "sd-agent-dist-"));
  writeFileSync(path.join(dir, "xperteer-agent.exe"), exe);
  writeFileSync(path.join(dir, "xperteer-agent-linux-amd64"), linux);
  writeFileSync(
    path.join(dir, "manifest.json"),
    JSON.stringify({ version: "1.3.0", files: { "xperteer-agent.exe": { sha256: sha(exe), size: exe.length }, "xperteer-agent-linux-amd64": { sha256: sha(linux), size: linux.length } } }),
  );
  process.env.AGENT_DIST_DIR = dir;
  resetEnvCache();
  resetAgentManifestCache();
});

beforeEach(async () => {
  f = await seedFixtures();
  resetEnrollFailures();
});

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function enroll(code: string, hostname: string | undefined, extra: Record<string, string> = {}) {
  const req = new NextRequest("http://localhost:3000/api/agent/v1/enroll", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, ...(hostname ? { hostname } : {}), version: "1.2.0", os: "windows/amd64", ...extra }),
  });
  const res = await enrollRoute(req, { params: Promise.resolve({}) });
  return { status: res.status, json: (await res.json()) as Json };
}

async function config(token: string) {
  const req = new NextRequest("http://localhost:3000/api/agent/v1/config", { headers: { authorization: `Bearer ${token}` } });
  const res = await configRoute(req, { params: Promise.resolve({}) });
  return { status: res.status, json: (await res.json()) as Json };
}

async function download(file: string) {
  const req = new NextRequest(`http://localhost:3000/api/agent/v1/download/${encodeURIComponent(file)}`);
  return downloadRoute(req, { params: Promise.resolve({ file }) });
}

const newKey = (input: Record<string, unknown> = {}) => createEnrollKey(f.adminCtx, createEnrollKeySchema.parse({ organizationId: f.orgA.id, ...input }));

describe("Einrichtungsschlüssel je Kunde", () => {
  it("richtet mehrere Rechner eines Kunden ein – je Rechner ein Agent mit dem Rechnernamen", async () => {
    const key = await newKey();
    expect(key.enrollment.code).toMatch(/^[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){3}$/);
    const stored = await prisma.monitorEnrollKey.findUniqueOrThrow({ where: { id: key.id } });
    expect(stored.keyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(key.enrollment.code);

    const a = await enroll(key.enrollment.code, "SAP01");
    const b = await enroll(key.enrollment.code.toLowerCase().replaceAll("-", ""), "TS02");
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.json.agentId).not.toBe(b.json.agentId);
    expect(a.json.name).toBe("SAP01");
    expect(a.json.organization).toBe(f.orgA.name);

    const agents = await prisma.monitorAgent.findMany({ where: { organizationId: f.orgA.id }, orderBy: { name: "asc" } });
    expect(agents.map((x) => [x.name, x.hostname, x.version, x.os])).toEqual([
      ["SAP01", "SAP01", "1.2.0", "windows/amd64"],
      ["TS02", "TS02", "1.2.0", "windows/amd64"],
    ]);
    expect(await prisma.monitorAgent.count({ where: { organizationId: f.orgB.id } })).toBe(0);
    expect((await prisma.monitorEnrollKey.findUniqueOrThrow({ where: { id: key.id } })).useCount).toBe(2);
    expect((await config(a.json.token)).status).toBe(200);

    const audits = await prisma.auditLog.findMany({ where: { action: { in: ["monitoring.enroll_key_create", "monitoring.agent_enroll"] } } });
    expect(audits.map((x) => x.action).sort()).toEqual(["monitoring.agent_enroll", "monitoring.agent_enroll", "monitoring.enroll_key_create"]);
    expect(JSON.stringify(audits)).not.toContain(key.enrollment.code);
  });

  it("richtet denselben Rechner neu ein, ohne einen zweiten Agenten anzulegen; der alte Schlüssel gilt nicht mehr", async () => {
    const key = await newKey();
    const first = await enroll(key.enrollment.code, "SAP01");
    const again = await enroll(key.enrollment.code, "sap01");
    expect(again.status).toBe(200);
    expect(again.json.agentId).toBe(first.json.agentId);
    expect(await prisma.monitorAgent.count({ where: { organizationId: f.orgA.id } })).toBe(1);
    expect((await prisma.monitorEnrollKey.findUniqueOrThrow({ where: { id: key.id } })).useCount).toBe(1);
    expect((await config(first.json.token)).status).toBe(401);
    expect((await config(again.json.token)).status).toBe(200);
  });

  it("lehnt ab: widerrufen, abgelaufen, ausgeschöpft, gesperrter Agent, ohne Rechnername, unbekannt", async () => {
    const limited = await newKey({ maxAgents: 1 });
    expect((await enroll(limited.enrollment.code, "PC1")).status).toBe(200);
    const full = await enroll(limited.enrollment.code, "PC2");
    expect(full.status).toBe(403);
    expect(full.json.error.code).toBe("enroll_key_exhausted");
    // Derselbe Rechner darf sich weiterhin neu einrichten.
    expect((await enroll(limited.enrollment.code, "PC1")).status).toBe(200);

    const agent = await prisma.monitorAgent.findFirstOrThrow({ where: { hostname: "PC1" } });
    await updateAgent(f.adminCtx, agent.id, { isActive: false });
    expect((await enroll(limited.enrollment.code, "PC1")).status).toBe(401);

    const key = await newKey();
    expect((await enroll(key.enrollment.code, undefined)).status).toBe(400);
    await revokeEnrollKey(f.adminCtx, key.id);
    expect((await enroll(key.enrollment.code, "PC3")).status).toBe(401);

    const expired = await newKey({ validDays: 1 });
    await prisma.monitorEnrollKey.update({ where: { id: expired.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await enroll(expired.enrollment.code, "PC4")).status).toBe(401);

    expect((await enroll("AAAA-BBBB-CCCC-DDDD", "PC5")).status).toBe(401);
    expect(await prisma.monitorAgent.count({ where: { hostname: { in: ["PC2", "PC3", "PC4", "PC5"] } } })).toBe(0);
  });

  it("ist Administratoren vorbehalten und zeigt den Schlüssel danach nicht wieder", async () => {
    await expect(createEnrollKey(f.agentCtx, createEnrollKeySchema.parse({ organizationId: f.orgA.id }))).rejects.toThrow();
    const key = await newKey({ validDays: 7, maxAgents: 3 });
    await enroll(key.enrollment.code, "PC1");
    const view = await getMonitoringAdmin(f.adminCtx);
    expect(view.enrollKeys).toHaveLength(1);
    expect(view.enrollKeys[0]).toMatchObject({ id: key.id, hint: key.enrollment.code.slice(-4), useCount: 1, maxAgents: 3, usable: true, organization: { id: f.orgA.id } });
    expect(JSON.stringify(view)).not.toContain(key.enrollment.code);
    await revokeEnrollKey(f.adminCtx, key.id);
    expect((await getMonitoringAdmin(f.adminCtx)).enrollKeys[0]!.usable).toBe(false);
  });
});

describe("Download und automatische Aktualisierung", () => {
  it("liefert die Programmdatei – auch unter dem persönlichen Namen – und nichts außerhalb des Manifests", async () => {
    const plain = await download("xperteer-agent.exe");
    expect(plain.status).toBe(200);
    expect(plain.headers.get("content-disposition")).toBe('attachment; filename="xperteer-agent.exe"');
    expect(plain.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await plain.arrayBuffer()).equals(exe)).toBe(true);

    const name = "xperteer-agent--servicedesk.xperteer.com--K7QM-2XPA-9DHT-B4WS.exe";
    const personal = await download(name);
    expect(personal.status).toBe(200);
    expect(personal.headers.get("content-disposition")).toBe(`attachment; filename="${name}"`);
    expect(Buffer.from(await personal.arrayBuffer()).equals(exe)).toBe(true);

    for (const bad of ["manifest.json", "../manifest.json", "xperteer-agent-linux-arm64", "x.exe"]) expect((await download(bad)).status, bad).toBe(404);
  });

  it("bietet älteren Agenten die neue Version an – passend zum System, abschaltbar, nie eine ältere", async () => {
    const key = await newKey();
    const win = await enroll(key.enrollment.code, "WIN1");
    const lin = await enroll(key.enrollment.code, "LIN1", { os: "linux/amd64" });
    const current = await enroll(key.enrollment.code, "WIN2", { version: "1.3.0" });
    const newer = await enroll(key.enrollment.code, "WIN3", { version: "2.0.0" });
    const dev = await enroll(key.enrollment.code, "WIN4", { version: "dev" });

    expect((await config(win.json.token)).json.update).toEqual({ version: "1.3.0", path: "download/xperteer-agent.exe", sha256: sha(exe), size: exe.length });
    expect((await config(lin.json.token)).json.update).toEqual({ version: "1.3.0", path: "download/xperteer-agent-linux-amd64", sha256: sha(linux), size: linux.length });
    for (const other of [current, newer, dev]) expect((await config(other.json.token)).json.update).toBeNull();

    const view = await getMonitoringAdmin(f.adminCtx);
    expect(view.release).toMatchObject({ version: "1.3.0", windowsUrl: "/api/agent/v1/download/xperteer-agent.exe" });
    expect(Object.fromEntries(view.agents.map((a) => [a.name, a.updateAvailable]))).toEqual({ WIN1: true, LIN1: true, WIN2: false, WIN3: false, WIN4: false });

    await updateMonitorSettings(f.adminCtx, { agentAutoUpdate: false });
    expect((await config(win.json.token)).json.update).toBeNull();
    await updateMonitorSettings(f.adminCtx, { agentAutoUpdate: true });
    expect((await config(win.json.token)).json.update).not.toBeNull();
  });
});
