import { expect, test, type Page } from "@playwright/test";
import { composer, login } from "./helpers";
import { E2E } from "./support/config";

/**
 * Fernwartung mit TeamViewer gegen den Nachbau der Web API (`tests/support/fake-teamviewer.ts`): Token hinterlegen und
 * testen, am Ticket einen Servicefall anlegen, Einladung als Entwurf, Link im Kundenportal, Beenden.
 */

async function teamViewer<T>(method: "GET" | "POST", path: string): Promise<T> {
  const res = await fetch(`${E2E.controlURL}/teamviewer${path}`, { method });
  if (!res.ok) throw new Error(`Steuerung ${method} /teamviewer${path}: ${res.status}`);
  return (await res.json()) as T;
}

type FakeState = {
  token: string;
  sessions: {
    code: string;
    state: string;
    description: string;
    end_customer?: { name?: string; email?: string };
  }[];
  requests: { method: string; path: string; body: unknown }[];
};

async function portalLogin(page: Page, email: string): Promise<void> {
  await page.goto(`${E2E.portalURL}/anmelden`);
  const status = await page.evaluate(
    async (address) =>
      (
        await fetch("/api/portal/auth/dev-login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: address }),
        })
      ).status,
    email,
  );
  expect(status).toBe(200);
}

test.describe.serial("Fernwartung (TeamViewer)", () => {
  const stamp = Date.now();
  const email = `tv${stamp}@nordwind-logistik.example`;
  let ticketNumber = 0;

  test.beforeAll(async () => {
    await teamViewer("POST", "/reset");
  });

  test.afterAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, "admin");
    await page.request.patch("/api/v1/admin/teamviewer", {
      data: { token: null },
    });
    await page.close();
  });

  test("Administrator hinterlegt das Skript-Token und testet die Verbindung", async ({ page }) => {
    const { token } = await teamViewer<FakeState>("GET", "/state");
    await login(page, "admin");
    await page.goto("/admin");
    await page.getByRole("tab", { name: "TeamViewer", exact: true }).click();
    await expect(page.getByTestId("teamviewer-token-state")).toHaveText("Nicht hinterlegt");
    await page.getByLabel("Skript-Token", { exact: true }).fill(token);
    await page.getByRole("button", { name: "Token speichern" }).click();
    await expect(page.getByText("Skript-Token gespeichert", { exact: true })).toBeVisible();
    await expect(page.getByTestId("teamviewer-token-state")).toContainText(`Hinterlegt, endet auf „…${token.slice(-4)}“`);
    await expect(page.getByText("Eingeschaltet", { exact: true })).toBeVisible();
    expect(await page.content()).not.toContain(token);

    await page.getByRole("button", { name: "Verbindung testen" }).click();
    const result = page.getByRole("status", {
      name: "Ergebnis des Verbindungstests",
    });
    await expect(result).toContainText("Verbindungstest bestanden");
    await expect(result.locator('[data-step="Anmeldung"]')).toHaveAttribute("data-ok", "true");
    expect((await teamViewer<FakeState>("GET", "/state")).sessions).toHaveLength(0);
  });

  test("Mitarbeiter startet die Fernwartung: Servicefall, Einladung als Entwurf, nichts wird gesendet", async ({ page }) => {
    await login(page, "admin");
    const list = (await (await page.request.get("/api/v1/organizations")).json()) as { items?: { id: string; name: string }[] } | { id: string; name: string }[];
    const org = (Array.isArray(list) ? list : list.items!).find((o) => o.name.startsWith("Nordwind"))!;
    const contactRes = await page.request.post(`/api/v1/organizations/${org.id}/contacts`, {
      data: {
        firstName: "Tina",
        lastName: `Fernwartung${stamp}`,
        email,
        portalAccess: true,
      },
    });
    expect(contactRes.ok()).toBe(true);
    const contact = (await contactRes.json()) as { id: string };
    const ticket = (await (
      await page.request.post("/api/v1/tickets", {
        data: {
          subject: `Kasse startet nicht ${stamp}`,
          descriptionHtml: "<p>GEHEIM-Inhalt</p>",
          organizationId: org.id,
          contactId: contact.id,
        },
      })
    ).json()) as { number: number };
    ticketNumber = ticket.number;

    await login(page, "agent");
    await page.goto(`/tickets/${ticketNumber}`);
    const panel = page.getByRole("region", { name: "Fernwartung" });
    await panel.getByRole("button", { name: "Fernwartung starten" }).click();
    await page.getByRole("button", { name: "Servicefall anlegen" }).click();
    await expect(page.getByText(/Servicefall s\d{2}-\d{3}-\d{3} angelegt/)).toBeVisible();

    const state = await teamViewer<FakeState>("GET", "/state");
    expect(state.sessions).toHaveLength(1);
    const code = state.sessions[0]!.code;
    expect(state.sessions[0]!.description).toBe(`#${ticketNumber} Kasse startet nicht ${stamp}`);
    expect(state.sessions[0]!.end_customer).toEqual({
      name: `Tina Fernwartung${stamp}`,
      email,
    });
    expect(JSON.stringify(state.requests)).not.toContain("GEHEIM");

    const card = panel.locator(`[data-remote-session="${code}"]`);
    await expect(card).toContainText("Wartet auf Kunden");
    await expect(card.getByRole("link", { name: "Verbinden" })).toHaveAttribute("href", /^https:\/\/start\.teamviewer\.example\//);
    // Einladung steht als Entwurf im Antwort-Editor – gesendet ist nichts.
    const editor = composer(page, "Öffentliche Antwort");
    await expect(editor).toContainText("Fernwartung starten");
    const timeline = (await (await page.request.get(`/api/v1/tickets/${ticketNumber}/timeline`)).json()) as { comments: unknown[]; events: { action: string }[] };
    expect(timeline.comments).toHaveLength(1);
    expect(timeline.events.map((e) => e.action)).toContain("remote.create");
  });

  test("Kunde sieht den Link im Portal; nach „Beenden“ nicht mehr", async ({ page }) => {
    await portalLogin(page, email);
    await page.goto(`${E2E.portalURL}/tickets/${ticketNumber}`);
    const remote = page.getByRole("region", { name: "Fernwartung" });
    await expect(remote.getByRole("link", { name: "Fernwartung starten" })).toHaveAttribute("href", /^https:\/\/get\.teamviewer\.example\//);

    await login(page, "agent");
    await page.goto(`/tickets/${ticketNumber}`);
    const panel = page.getByRole("region", { name: "Fernwartung" });
    await panel.getByRole("button", { name: "Beenden" }).click();
    await page.getByRole("button", { name: "Beenden", exact: true }).last().click();
    await expect(panel).toContainText("Beendet");
    expect((await teamViewer<FakeState>("GET", "/state")).sessions[0]!.state).toBe("Closed");

    await portalLogin(page, email);
    await page.goto(`${E2E.portalURL}/tickets/${ticketNumber}`);
    await expect(page.getByRole("heading", { name: `Kasse startet nicht ${stamp}` })).toBeVisible();
    await expect(page.getByRole("region", { name: "Fernwartung" })).toHaveCount(0);
  });
});
