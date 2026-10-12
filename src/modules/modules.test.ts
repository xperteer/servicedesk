import { describe, expect, it } from "vitest";
import type { Ctx } from "@/lib/context";
import { ForbiddenError, NotFoundError, UnauthorizedError } from "@/lib/errors";
import { diffFields } from "@/modules/audit/audit";
import { safeReturnTo } from "@/modules/auth/entra";
import { assertCan, assertOrgAccess, can, orgIdWhere, orgScopeWhere } from "@/modules/auth/permissions";
import { parseTicketNumber, toPrefixTsQuery } from "@/modules/search/service";
import { buildTicketOrderBy, buildTicketWhere } from "@/modules/tickets/filters";
import { createTicketSchema, ticketFilterSchema, updateTicketSchema } from "@/modules/tickets/schemas";
import { contactSchema, contractSchema, updateOrganizationSchema } from "@/modules/organizations/schemas";

const user = (role: "ADMIN" | "AGENT") => ({ id: "u1", email: "u@test", name: "U", role });
const admin: Ctx = { actorType: "USER", user: user("ADMIN"), scope: { kind: "all" } };
const agent: Ctx = { actorType: "USER", user: user("AGENT"), scope: { kind: "all" } };
const restricted: Ctx = { actorType: "USER", user: user("AGENT"), scope: { kind: "restricted", organizationIds: ["orgA"] } };
const anonymous: Ctx = { actorType: "USER", user: null, scope: { kind: "all" } };

describe("Berechtigungen", () => {
  it("trennt Agenten- und Administratorrechte", () => {
    expect(can(agent, "ticket.write")).toBe(true);
    expect(can(agent, "time.export")).toBe(false);
    expect(can(agent, "contract.write")).toBe(false);
    expect(can(agent, "user.manage")).toBe(false);
    expect(can(admin, "user.manage")).toBe(true);
    expect(() => assertCan(agent, "audit.read")).toThrow(ForbiddenError);
    expect(() => assertCan(anonymous, "ticket.read")).toThrow(UnauthorizedError);
  });
  it("beschränkt den Kundenumfang und verrät keine fremden Daten", () => {
    expect(orgScopeWhere(admin)).toEqual({});
    expect(orgScopeWhere(restricted)).toEqual({ organizationId: { in: ["orgA"] } });
    expect(orgIdWhere(restricted)).toEqual({ id: { in: ["orgA"] } });
    expect(() => assertOrgAccess(restricted, "orgA")).not.toThrow();
    expect(() => assertOrgAccess(restricted, "orgB")).toThrow(NotFoundError);
  });
});

describe("Ticketfilter", () => {
  it("ergänzt immer die Kundentrennung und blendet zusammengeführte Tickets aus", () => {
    const where = buildTicketWhere({}, restricted) as { AND: object[] };
    expect(where.AND).toContainEqual({ organizationId: { in: ["orgA"] } });
    expect(where.AND).toContainEqual({ mergedIntoId: null });
    // Ein Filter auf einen fremden Kunden hebt die Einschränkung nicht auf (UND-Verknüpfung).
    const foreign = buildTicketWhere({ organizationId: ["orgB"] }, restricted) as { AND: object[] };
    expect(foreign.AND).toContainEqual({ organizationId: { in: ["orgA"] } });
    expect(foreign.AND).toContainEqual({ organizationId: { in: ["orgB"] } });
  });
  it("löst „mir“ und „nicht zugewiesen“ auf", () => {
    const where = buildTicketWhere({ assignee: ["me", "none"] }, agent) as { AND: object[] };
    expect(where.AND).toContainEqual({ OR: [{ assigneeId: { in: ["u1"] } }, { assigneeId: null }] });
  });
  it("validiert Filter und Sortierung", () => {
    expect(ticketFilterSchema.safeParse({ status: ["OPEN"], sla: "breached" }).success).toBe(true);
    expect(ticketFilterSchema.safeParse({ status: ["KAPUTT"] }).success).toBe(false);
    expect(buildTicketOrderBy("organization", "asc")[0]).toEqual({ organization: { name: "asc" } });
    expect(buildTicketOrderBy("number", "desc")).toEqual([{ number: "desc" }]);
  });
});

describe("Eingabeschemata", () => {
  it("setzt bei Teiländerungen keine Standardwerte (Zod 4)", () => {
    expect(updateTicketSchema.parse({})).toEqual({});
    expect(updateOrganizationSchema.parse({ phone: "" })).toEqual({ phone: null });
    expect(contactSchema.parse({ lastName: "Weber", email: "S.Weber@Example.COM" })).toEqual({ lastName: "Weber", email: "s.weber@example.com" });
  });
  it("normalisiert Tags und prüft Pflichtfelder", () => {
    const parsed = createTicketSchema.parse({ subject: "  Betreff  ", descriptionHtml: "<p>x</p>", organizationId: "o", tags: ["EDI", " As2 "] });
    expect(parsed).toMatchObject({ subject: "Betreff", tags: ["edi", "as2"], priority: "NORMAL", channel: "MANUAL" });
    expect(createTicketSchema.safeParse({ subject: "ab", descriptionHtml: "", organizationId: "o" }).success).toBe(false);
    expect(createTicketSchema.safeParse({ subject: "abc", descriptionHtml: "x", organizationId: "o", tags: ["mit leerzeichen"] }).success).toBe(false);
  });
  it("prüft Verträge auf stimmige Kontingente und Laufzeiten", () => {
    const base = { name: "Vertrag", validFrom: "2026-01-01", hourlyRateCents: 12000 };
    expect(contractSchema.safeParse(base).success).toBe(true);
    expect(contractSchema.safeParse({ ...base, validTo: "2025-12-31" }).success).toBe(false);
    expect(contractSchema.safeParse({ ...base, includedMinutes: 600 }).success).toBe(false); // Periode fehlt
    expect(contractSchema.safeParse({ ...base, includedMinutes: 600, quotaPeriod: "MONTH" }).success).toBe(true);
  });
});

describe("Suche und Hilfsfunktionen", () => {
  it("baut sichere Präfix-Suchausdrücke", () => {
    expect(toPrefixTsQuery("B1if Deadl")).toBe("b1if:* & deadl:*");
    expect(toPrefixTsQuery("a'b); DROP TABLE x;--")).toBe("drop:* & table:*");
    expect(toPrefixTsQuery("!!")).toBeNull();
    expect(toPrefixTsQuery("Müller & Söhne")).toBe("müller:* & söhne:*");
  });
  it("erkennt Ticketnummern", () => {
    expect(parseTicketNumber("#1042")).toBe(1042);
    expect(parseTicketNumber(" 1042 ")).toBe(1042);
    expect(parseTicketNumber("10 42")).toBeNull();
    expect(parseTicketNumber("abc")).toBeNull();
  });
  it("erlaubt nach der Anmeldung nur interne Rücksprungziele", () => {
    expect(safeReturnTo("/tickets/1042?x=1")).toBe("/tickets/1042?x=1");
    expect(safeReturnTo("https://boese.example")).toBe("/");
    expect(safeReturnTo("//boese.example")).toBe("/");
    expect(safeReturnTo("/\\boese.example")).toBe("/");
    expect(safeReturnTo("/api/auth/logout")).toBe("/");
    expect(safeReturnTo(null)).toBe("/");
    // Browser entfernen Tabs und Zeilenumbrüche aus URLs: „/\t/host“ würde sonst zu „//host“.
    for (const evil of ["/\t/boese.example/x", "/\n/boese.example", "/\r/boese.example", "/%09/boese.example".replace("%09", "\t")]) {
      expect(safeReturnTo(evil)).toBe("/");
    }
    expect(safeReturnTo(["/a", "/b"])).toBe("/");
    expect(safeReturnTo("/tickets/../api/auth/logout")).toBe("/");
    expect(new URL(safeReturnTo("/tickets?view=1"), "https://servicedesk.example.de").host).toBe("servicedesk.example.de");
  });
  it("protokolliert nur tatsächliche Änderungen", () => {
    const before = { name: "A", active: true, at: new Date("2030-01-01T00:00:00Z"), tags: ["x"] };
    expect(diffFields(before, { name: "A", active: false, at: new Date("2030-01-01T00:00:00Z"), tags: ["x"] }, ["name", "active", "at", "tags"])).toEqual({ active: { from: true, to: false } });
    expect(diffFields(before, {}, ["name"])).toEqual({});
  });
});
