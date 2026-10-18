import { expect, test, type APIRequestContext } from "@playwright/test";
import { E2E } from "./support/config";
import { login } from "./helpers";

/** Führt einen Job im echten Worker aus (Steuerung des Hilfsprozesses `support/mail-stack.ts`). */
async function runJob(name: string): Promise<unknown> {
  const res = await fetch(`${E2E.controlURL}/jobs/${name}`, { method: "POST" });
  if (!res.ok) throw new Error(`Job ${name}: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { result: unknown }).result;
}

const CUSTOMER = "Hansen Elektrotechnik GmbH";

/** Agent-Schnittstelle so, wie der Agent sie aufruft: ohne Cookie und Origin, nur mit Bearer-Schlüssel. */
async function agentCall(request: APIRequestContext, token: string, method: "GET" | "POST", path: string, data?: unknown) {
  const res = method === "GET" ? await request.get(`/api/agent/v1/${path}`, { headers: { authorization: `Bearer ${token}` } }) : await request.post(`/api/agent/v1/${path}`, { headers: { authorization: `Bearer ${token}` }, data });
  expect(res.status(), `${method} ${path}`).toBe(200);
  return res.json();
}

test.describe("Monitoring", () => {
  let agentId: string | null = null;

  test.afterEach(async ({ page }) => {
    // Den Agenten wieder entfernen, sonst meldete ihn der Worker in späteren Tests als offline.
    if (agentId) await page.request.delete(`/api/v1/admin/monitoring/agents/${agentId}`);
    agentId = null;
  });

  test("Agent und Prüfung anlegen, Störung melden: rote Kachel, internes Ticket, Vermerk bei Wiederherstellung", async ({ page, playwright }) => {
    await login(page, "admin");
    await page.goto("/admin?tab=monitoring");
    await expect(page.getByRole("tab", { name: "Monitoring", exact: true })).toHaveAttribute("aria-selected", "true");

    // Agent anlegen → Einrichtungscode wird genau einmal angezeigt.
    await page.getByRole("button", { name: "Agent anlegen" }).click();
    const agentDialog = page.getByRole("dialog", { name: "Agent anlegen" });
    await agentDialog.getByLabel("Kunde").selectOption({ label: CUSTOMER });
    await agentDialog.getByLabel("Name").fill("E2E-Server");
    await agentDialog.getByRole("button", { name: "Agent anlegen" }).click();
    const enrollment = page.getByRole("dialog", { name: "Einrichtungscode" });
    await expect(enrollment).toContainText("Der Code wird nur jetzt angezeigt");
    const code = (await enrollment.getByTestId("enrollment-code").textContent())!.trim();
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    await expect(enrollment).toContainText(`install --server ${E2E.baseURL} --code ${code}`);
    await enrollment.getByRole("button", { name: "Fertig" }).click();

    // Einrichtung wie durch den Agenten (eigener Anfragekontext ohne Sitzung).
    const machine = await playwright.request.newContext({ baseURL: E2E.baseURL });
    try {
      const enrolled = await machine.post("/api/agent/v1/enroll", { data: { code, hostname: "e2e-host", version: "1.0.0", os: "linux/amd64" } });
      expect(enrolled.status()).toBe(200);
      const { token, agentId: id } = (await enrolled.json()) as { token: string; agentId: string };
      agentId = id;
      // Derselbe Code ein zweites Mal: abgelehnt.
      expect((await machine.post("/api/agent/v1/enroll", { data: { code } })).status()).toBe(401);

      // Prüfung über das Formular anlegen (Schwelle 1: der erste Fehlschlag ist eine Störung).
      const card = page.getByTestId("admin-agent").filter({ hasText: "E2E-Server" });
      await expect(card).toContainText("online");
      await card.getByRole("button", { name: "Prüfung", exact: true }).click();
      const checkDialog = page.getByRole("dialog", { name: "Prüfung anlegen" });
      await checkDialog.getByLabel("Name").fill("E2E SQL Server");
      await checkDialog.getByLabel("Prüfart").selectOption("TCP");
      await checkDialog.getByLabel("Rechner oder IP-Adresse").fill("sql01.hansen.local");
      await checkDialog.getByLabel("Port", { exact: true }).fill("1433");
      await checkDialog.getByLabel("Fehlschläge bis „Störung“").fill("1");
      await checkDialog.getByRole("button", { name: "Prüfung anlegen" }).click();
      await expect(card.getByTestId("admin-check")).toContainText("sql01.hansen.local:1433");

      const config = (await agentCall(machine, token, "GET", "config")) as { checks: { id: string; name: string; type: string; params: { host: string; port: number } }[] };
      const check = config.checks.find((c) => c.name === "E2E SQL Server")!;
      expect(check).toMatchObject({ type: "TCP", params: { host: "sql01.hansen.local", port: 1433 } });

      // Störung melden und auswerten.
      const failed = (await agentCall(machine, token, "POST", "results", { agent: { hostname: "e2e-host" }, results: [{ checkId: check.id, at: new Date().toISOString(), status: "FAIL", message: "Verbindung abgelehnt (ECONNREFUSED)" }] })) as { accepted: number };
      expect(failed.accepted).toBe(1);
      await runJob("monitoring.evaluate");

      await page.goto("/monitoring");
      await expect(page.getByRole("heading", { name: "Monitoring" })).toBeVisible();
      const tile = page.getByTestId("monitor-tile").filter({ hasText: CUSTOMER });
      await expect(tile).toHaveAttribute("data-health", "down");
      const row = page.getByTestId("monitor-check").filter({ hasText: "E2E SQL Server" });
      await expect(row).toHaveAttribute("data-state", "DOWN");
      await expect(row).toContainText("ECONNREFUSED");

      // „Nur Störungen“ zeigt den Kunden weiter an.
      await page.getByRole("button", { name: "Nur Störungen" }).click();
      await expect(page.getByRole("button", { name: "Nur Störungen" })).toHaveAttribute("aria-pressed", "true");
      await expect(row).toBeVisible();

      // Das Ticket: intern, Kanal Monitoring, Hinweis mit Link zur Prüfung.
      const ticketLink = row.getByRole("link", { name: /^#\d+$/ });
      const number = Number((await ticketLink.textContent())!.slice(1));
      await ticketLink.click();
      await page.waitForURL(new RegExp(`/tickets/${number}$`));
      await expect(page.getByRole("heading", { name: `Monitoring: „E2E SQL Server“ bei ${CUSTOMER} gestört` })).toBeVisible();
      const banner = page.getByRole("region", { name: "Aus Monitoring" });
      await expect(banner).toContainText("Prüfung „E2E SQL Server“ gestört");
      const ticket = (await (await page.request.get(`/api/v1/tickets/${number}`)).json()) as { channel: string; contact: unknown; priority: string };
      expect(ticket).toMatchObject({ channel: "MONITORING", contact: null, priority: "HIGH" });
      const mail = (await (await page.request.get(`/api/v1/tickets/${number}/timeline`)).json()) as { comments: { visibility: string; mail: unknown }[] };
      expect(mail.comments.every((c) => c.visibility === "INTERNAL" && c.mail === null)).toBe(true);

      // Wiederherstellung → interner Vermerk im Ticket, Ticket bleibt offen.
      await agentCall(machine, token, "POST", "results", { results: [{ checkId: check.id, at: new Date().toISOString(), status: "OK", latencyMs: 4 }] });
      await runJob("monitoring.evaluate");
      await page.reload();
      await expect(page.getByText(/„E2E SQL Server“ ist wieder erreichbar – nach/)).toBeVisible();
      await expect(banner).toContainText("wieder in Ordnung seit");
      await banner.getByRole("link", { name: "Zur Prüfung" }).click();
      await page.waitForURL(/\/monitoring\?check=/);
      await expect(page.getByRole("dialog", { name: "E2E SQL Server" })).toContainText("In Ordnung");
    } finally {
      await machine.dispose();
    }
  });

  test("Agenten sehen die Übersicht, aber nicht die Verwaltung des Monitorings", async ({ page }) => {
    await login(page, "agent");
    await page.goto("/monitoring");
    await expect(page.getByRole("heading", { name: "Monitoring" })).toBeVisible();
    expect((await page.request.get("/api/v1/admin/monitoring")).status()).toBe(403);
  });
});
