import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";
import { GET as getTicketRoute, PATCH as patchTicketRoute } from "@/app/api/v1/tickets/[id]/route";
import { POST as createTicketRoute } from "@/app/api/v1/tickets/route";
import { GET as listUsersRoute } from "@/app/api/v1/admin/users/route";
import { POST as devLoginRoute } from "@/app/api/auth/dev-login/route";
import { prisma } from "@/lib/db";
import { parseEnv, resetEnvCache } from "@/lib/env";
import { ConflictError, ForbiddenError } from "@/lib/errors";
import { auditLoginDenied, LoginDeniedError, resolveEntraUser } from "@/modules/auth/entra";
import { createSession, destroySession, hashToken, resolveSession, SESSION_COOKIE } from "@/modules/auth/session";
import { updateUser } from "@/modules/users/service";
import { seedFixtures, type Fixtures } from "./helpers";

let f: Fixtures;

function request(path: string, init: { method?: string; token?: string; body?: unknown; origin?: string } = {}) {
  return new NextRequest(`http://localhost:3000${path}`, {
    method: init.method ?? "GET",
    headers: {
      ...(init.token ? { cookie: `${SESSION_COOKIE}=${init.token}` } : {}),
      ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(init.origin ? { origin: init.origin } : {}),
      host: "localhost:3000",
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
}
const params = <P extends Record<string, string>>(p: P) => ({ params: Promise.resolve(p) });

beforeEach(async () => {
  f = await seedFixtures();
});

describe("Sitzungen", () => {
  it("speichert nur den Hash des Tokens und löst gültige Sitzungen auf", async () => {
    const { token } = await createSession({ userId: f.agent.id, authMethod: "DEV" });
    const stored = await prisma.session.findFirstOrThrow({ where: { userId: f.agent.id } });
    expect(stored.tokenHash).toBe(hashToken(token));
    expect(stored.tokenHash).not.toContain(token);

    const session = await resolveSession(token);
    expect(session?.user).toMatchObject({ id: f.agent.id, role: "AGENT" });
    expect(session?.scope).toEqual({ kind: "all" });
    expect(await resolveSession("unbekannt")).toBeNull();
    expect(await resolveSession(undefined)).toBeNull();

    await destroySession(token);
    expect(await resolveSession(token)).toBeNull();
  });

  it("liefert für eingeschränkte Benutzer den Kundenumfang und verwirft abgelaufene Sitzungen", async () => {
    const { token } = await createSession({ userId: f.restricted.id, authMethod: "DEV" });
    expect((await resolveSession(token))?.scope).toEqual({ kind: "restricted", organizationIds: [f.orgA.id] });
    await prisma.session.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await resolveSession(token)).toBeNull();
    expect(await prisma.session.count()).toBe(0);
  });

  it("beendet alle Sitzungen, wenn ein Benutzer deaktiviert wird", async () => {
    const { token } = await createSession({ userId: f.agent.id, authMethod: "DEV" });
    await updateUser(f.adminCtx, f.agent.id, { isActive: false });
    expect(await resolveSession(token)).toBeNull();
  });

  it("schützt den letzten Administrator", async () => {
    await expect(updateUser(f.adminCtx, f.admin.id, { role: "AGENT" })).rejects.toBeInstanceOf(ConflictError);
    await expect(updateUser(f.adminCtx, f.admin.id, { isActive: false })).rejects.toBeInstanceOf(ConflictError);
  });
});

describe("API-Schutz", () => {
  it("verweigert Zugriffe ohne Sitzung und fremde Ursprünge", async () => {
    const res = await getTicketRoute(request("/api/v1/tickets/1000"), params({ id: "1000" }));
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { code: "unauthorized" } });

    const { token } = await createSession({ userId: f.agent.id, authMethod: "DEV" });
    const crossSite = await createTicketRoute(request("/api/v1/tickets", { method: "POST", token, origin: "https://boese.example", body: {} }), params({}));
    expect(crossSite.status).toBe(403);
  });

  it("validiert Eingaben und liefert verständliche Fehler", async () => {
    const { token } = await createSession({ userId: f.agent.id, authMethod: "DEV" });
    const res = await createTicketRoute(request("/api/v1/tickets", { method: "POST", token, origin: "http://localhost:3000", body: { subject: "x", descriptionHtml: "", organizationId: f.orgA.id } }), params({}));
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: { code: string; details: { path: string }[] } };
    expect(json.error.code).toBe("validation");
    expect(json.error.details[0]!.path).toBe("subject");

    const broken = new NextRequest("http://localhost:3000/api/v1/tickets", { method: "POST", headers: { cookie: `${SESSION_COOKIE}=${token}`, "content-type": "application/json" }, body: "{kein json" });
    expect((await createTicketRoute(broken, params({}))).status).toBe(400);
  });

  it("legt über die API ein Ticket an, ändert es und setzt Rollen sowie Kundentrennung durch", async () => {
    const agent = await createSession({ userId: f.agent.id, authMethod: "DEV" });
    const created = await createTicketRoute(
      request("/api/v1/tickets", { method: "POST", token: agent.token, origin: "http://localhost:3000", body: { subject: "API-Ticket", descriptionHtml: "<p>Über die REST-API</p>", organizationId: f.orgB.id } }),
      params({}),
    );
    expect(created.status).toBe(201);
    const { number } = (await created.json()) as { number: number };

    const patched = await patchTicketRoute(request(`/api/v1/tickets/${number}`, { method: "PATCH", token: agent.token, body: { priority: "HIGH" } }), params({ id: String(number) }));
    expect(patched.status).toBe(200);
    expect(await patched.json()).toMatchObject({ changed: ["priority"] });

    // Agenten dürfen die Benutzerverwaltung nicht aufrufen.
    expect((await listUsersRoute(request("/api/v1/admin/users", { token: agent.token }), params({}))).status).toBe(403);

    // Eingeschränkter Benutzer: fremdes Ticket ist „nicht vorhanden“.
    const restricted = await createSession({ userId: f.restricted.id, authMethod: "DEV" });
    const hidden = await getTicketRoute(request(`/api/v1/tickets/${number}`, { token: restricted.token }), params({ id: String(number) }));
    expect(hidden.status).toBe(404);
  });
});

describe("Entwicklungs-Anmeldung und Konfiguration", () => {
  it("ist in Produktion abgeschaltet und führt dort zu einem Startfehler, wenn sie aktiviert wird", async () => {
    const base = { DATABASE_URL: "postgresql://x", NODE_ENV: "production" };
    expect(() => parseEnv({ ...base, AUTH_DEV_LOGIN: "true", ENTRA_TENANT_ID: "t", ENTRA_CLIENT_ID: "c", ENTRA_CLIENT_SECRET: "s" })).toThrow(/AUTH_DEV_LOGIN/);
    expect(() => parseEnv(base)).toThrow(/ENTRA/);
    const prod = parseEnv({ ...base, ENTRA_TENANT_ID: "t", ENTRA_CLIENT_ID: "c", ENTRA_CLIENT_SECRET: "s" });
    expect(prod).toMatchObject({ APP_ENV: "production", devLoginEnabled: false, entraConfigured: true });
    expect(parseEnv({ DATABASE_URL: "postgresql://x", AUTH_DEV_LOGIN: "true" }).devLoginEnabled).toBe(true);
    // Produktions-Build mit versehentlich übernommener Entwicklungs-Konfiguration: Start wird verweigert.
    expect(() => parseEnv({ ...base, APP_ENV: "development", AUTH_DEV_LOGIN: "true" })).toThrow(/APP_ENV=test/);
    expect(parseEnv({ ...base, APP_ENV: "test", AUTH_DEV_LOGIN: "true" }).devLoginEnabled).toBe(true);
  });

  it("verlangt in Produktion HTTPS für APP_URL – außer auf localhost", () => {
    const prod = { DATABASE_URL: "postgresql://x", NODE_ENV: "production", ENTRA_TENANT_ID: "t", ENTRA_CLIENT_ID: "c", ENTRA_CLIENT_SECRET: "s" };
    expect(() => parseEnv({ ...prod, APP_URL: "http://servicedesk.intern.example" })).toThrow(/https/);
    expect(parseEnv({ ...prod, APP_URL: "https://servicedesk.intern.example" }).APP_ENV).toBe("production");
    expect(parseEnv({ ...prod, APP_URL: "http://localhost:3000" }).APP_ENV).toBe("production");
  });

  it("die Route antwortet mit 404, wenn die Entwicklungs-Anmeldung nicht aktiv ist", async () => {
    const before = process.env.AUTH_DEV_LOGIN;
    try {
      process.env.AUTH_DEV_LOGIN = "false";
      resetEnvCache();
      const res = await devLoginRoute(request("/api/auth/dev-login", { method: "POST", body: { userId: f.admin.id } }), params({}));
      expect(res.status).toBe(404);
      expect(await prisma.session.count()).toBe(0);

      process.env.AUTH_DEV_LOGIN = "true";
      resetEnvCache();
      const ok = await devLoginRoute(request("/api/auth/dev-login", { method: "POST", body: { userId: f.admin.id } }), params({}));
      expect(ok.status).toBe(200);
      expect(ok.headers.get("set-cookie")).toMatch(/sd_session=.*HttpOnly/i);
    } finally {
      process.env.AUTH_DEV_LOGIN = before;
      resetEnvCache();
    }
  });
});

describe("Zuordnung von Entra-ID-Konten", () => {
  const profile = (email: string, oid = `oid-${email}`) => ({ oid, tenantId: "tenant", email, name: "Neu Angemeldet" });

  it("lässt nur vorab angelegte Benutzer zu und verknüpft sie beim ersten Login", async () => {
    await expect(resolveEntraUser(profile("fremd@example.com"))).rejects.toBeInstanceOf(ForbiddenError);
    const user = await resolveEntraUser(profile("agent@test.local", "oid-1"));
    expect(user.id).toBe(f.agent.id);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: f.agent.id } })).entraObjectId).toBe("oid-1");
    // Ein anderes Entra-Konto kann dieselbe E-Mail-Adresse nicht übernehmen.
    await expect(resolveEntraUser(profile("agent@test.local", "oid-2"))).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("legt Administratoren aus INITIAL_ADMIN_EMAILS an und lehnt deaktivierte Benutzer ab", async () => {
    const before = process.env.INITIAL_ADMIN_EMAILS;
    try {
      process.env.INITIAL_ADMIN_EMAILS = "chef@xperteer.example";
      resetEnvCache();
      const admin = await resolveEntraUser(profile("chef@xperteer.example"));
      expect(admin.role).toBe("ADMIN");
    } finally {
      process.env.INITIAL_ADMIN_EMAILS = before;
      resetEnvCache();
    }
    await prisma.user.update({ where: { id: f.agent.id }, data: { isActive: false } });
    await expect(resolveEntraUser(profile("agent@test.local"))).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("protokolliert abgelehnte Anmeldungen mit Grund und Konto", async () => {
    const denied = async (email: string) => {
      const err = await resolveEntraUser(profile(email)).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(LoginDeniedError);
      await auditLoginDenied(err as LoginDeniedError, { ip: "203.0.113.7", requestId: "req-1" });
    };
    await denied("fremd@example.com");
    await prisma.user.update({ where: { id: f.agent.id }, data: { isActive: false } });
    await denied("agent@test.local");

    const rows = await prisma.auditLog.findMany({ where: { action: "auth.login_denied" }, orderBy: { at: "asc" } });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ actorType: "SYSTEM", actorUserId: null, entityId: "unbekannt", ip: "203.0.113.7", metadata: { method: "ENTRA", reason: "not_provisioned", email: "fremd@example.com" } });
    expect(rows[1]).toMatchObject({ entityId: f.agent.id, metadata: { reason: "inactive", email: "agent@test.local" } });
  });
});
