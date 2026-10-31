import { expect, test, type Page } from "@playwright/test";
import { login } from "./helpers";
import { E2E } from "./support/config";

/**
 * Kundenportal auf eigenem Host (portal.localhost): Freischalten im Arbeitsbereich, Anmeldung über den
 * Entwicklungsadapter des Portals, Ticket mit Anhang eröffnen, öffentliche Antwort sehen (interne Notiz nicht),
 * „Problem gelöst“ – und die Trennung der Hosts.
 */

const PORTAL = E2E.portalURL;
// Kleinstes gültiges PNG (1×1 Pixel)
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

/** Anmeldung im Portal über den Entwicklungsadapter – aus der Seite heraus (der Host ist nur im Browser auflösbar). */
async function portalLogin(page: Page, email: string): Promise<void> {
  await page.goto(`${PORTAL}/anmelden`);
  const status = await page.evaluate(
    async (address) => (await fetch("/api/portal/auth/dev-login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: address }) })).status,
    email,
  );
  expect(status).toBe(200);
}

async function fetchStatus(page: Page, path: string): Promise<number> {
  return page.evaluate(async (p) => (await fetch(p)).status, path);
}

test.describe.serial("Kundenportal", () => {
  let ticketNumber = 0;
  const stamp = Date.now();

  test("Mitarbeiter schaltet einen Ansprechpartner für das Portal frei", async ({ page }) => {
    await login(page, "admin");
    await page.goto("/customers");
    await page.getByRole("textbox", { name: "Kunden suchen" }).fill("Nordwind");
    await page.getByRole("link", { name: /Nordwind Logistik/ }).first().click();
    await page.getByRole("button", { name: "Jan Petersen bearbeiten" }).click();
    await page.getByLabel("Zugang zum Kundenportal").check();
    await page.getByRole("button", { name: "Ansprechpartner speichern" }).click();
    const portalUsers = page.getByRole("list", { name: "Benutzer des Kundenportals" });
    await expect(portalUsers).toContainText("Jan Petersen");
    // Mit der Freischaltung geht standardmäßig eine Einladung hinaus (E-Mail an den Graph-Nachbau).
    await expect(portalUsers).toContainText("eingeladen gerade eben");
  });

  test("ohne Freischaltung: kein Zugang", async ({ page }) => {
    await page.goto(`${PORTAL}/anmelden`);
    await page.getByLabel("E-Mail-Adresse (Test-Anmeldung)").fill("m.lange@nordwind-logistik.example");
    await page.getByRole("button", { name: "Anmelden" }).click();
    await expect(page.getByText(/Kein Zugang – bitte wenden Sie sich an xperteer/)).toBeVisible();
  });

  test("Kunde eröffnet ein Ticket mit Anhang", async ({ page }) => {
    await portalLogin(page, "jan.petersen@nordwind-logistik.example");
    await page.goto(`${PORTAL}/`);
    await expect(page.getByRole("heading", { name: /Jan$/ })).toBeVisible();
    await page.getByRole("link", { name: "Neues Ticket" }).first().click();
    await page.getByLabel("Betreff").fill(`Etiketten drucken nicht ${stamp}`);
    await page.getByLabel("Beschreibung").fill("Seit dem Update druckt der Etikettendrucker nicht mehr.\n\nFehlermeldung siehe Anhang.");
    await page.getByLabel("Beeinträchtigt unsere Arbeit").check();
    await page.locator("#portal-new-files").setInputFiles({ name: "fehlermeldung.png", mimeType: "image/png", buffer: PNG });
    await expect(page.getByRole("list", { name: "Gewählte Dateien" })).toContainText("fehlermeldung.png");
    await page.getByRole("button", { name: "Ticket eröffnen" }).click();
    await page.waitForURL(/\/tickets\/\d+$/);
    ticketNumber = Number(new URL(page.url()).pathname.split("/").pop());
    await expect(page.getByRole("heading", { name: `Etiketten drucken nicht ${stamp}` })).toBeVisible();
    await expect(page.getByText("Eingegangen").first()).toBeVisible();
    await expect(page.getByRole("link", { name: "fehlermeldung.png" })).toBeVisible();
  });

  test("Mitarbeiter sieht das Portal-Ticket, notiert intern und antwortet öffentlich", async ({ page }) => {
    await login(page, "agent");
    await page.goto(`/tickets/${ticketNumber}`);
    await expect(page.getByRole("heading", { name: `Etiketten drucken nicht ${stamp}` })).toBeVisible();
    await expect(page.getByTestId("requested-priority")).toContainText("Beeinträchtigt unsere Arbeit");
    const post = (kind: string, text: string) => page.request.post(`/api/v1/tickets/${ticketNumber}/comments`, { data: { kind, bodyHtml: `<p>${text}</p>` } });
    expect((await post("INTERNAL_NOTE", `INTERN-${stamp} Druckertreiber 4.2 defekt`)).ok()).toBeTruthy();
    expect((await post("PUBLIC_REPLY", `Bitte installieren Sie den Treiber neu, Herr Petersen. ${stamp}`)).ok()).toBeTruthy();
    const ticket = (await (await page.request.get(`/api/v1/tickets/${ticketNumber}`)).json()) as { channel: string };
    expect(ticket.channel).toBe("PORTAL");
  });

  test("Kunde sieht die öffentliche Antwort, nicht die interne Notiz, und markiert das Problem als gelöst", async ({ page }) => {
    await portalLogin(page, "jan.petersen@nordwind-logistik.example");
    await page.goto(`${PORTAL}/tickets/${ticketNumber}`);
    await expect(page.getByText(`Bitte installieren Sie den Treiber neu, Herr Petersen. ${stamp}`)).toBeVisible();
    await expect(page.getByText(`INTERN-${stamp}`)).toHaveCount(0);
    expect(await page.content()).not.toContain(`INTERN-${stamp}`);
    await page.getByRole("button", { name: "Problem gelöst" }).click();
    await page.getByRole("button", { name: "Ja, Problem gelöst" }).click();
    await expect(page.getByText("Gelöst").first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Problem gelöst" })).toHaveCount(0);

    // Auf dem Host des Portals gibt es weder Arbeitsbereich noch Mitarbeiter-API.
    expect((await page.goto(`${PORTAL}/login`))?.status()).toBe(404);
    expect((await page.goto(`${PORTAL}/admin/users`))?.status()).toBe(404);
    expect(await fetchStatus(page, "/api/v1/tickets")).toBe(404);
    expect(await fetchStatus(page, "/api/auth/dev-login")).toBe(404);
  });

  test("Mitarbeiter sieht „Gelöst“ durch den Kunden; das Portal ist auf dem Host des Arbeitsbereichs nicht erreichbar", async ({ page }) => {
    await login(page, "agent");
    const ticket = (await (await page.request.get(`/api/v1/tickets/${ticketNumber}`)).json()) as { status: string };
    expect(ticket.status).toBe("SOLVED");
    await page.goto(`/tickets/${ticketNumber}`);
    await page.getByLabel("Änderungen anzeigen").check();
    await expect(page.getByText("Jan Petersen (Kundenportal)").first()).toBeVisible();
    expect((await page.goto("/portal"))?.status()).toBe(404);
    expect((await page.request.get("/api/portal/me")).status()).toBe(404);
  });
});

test("hinter dem Webserver (HTTPS, X-Forwarded-Proto): Portalseiten ohne Serverfehler", async ({ request }) => {
  // Wie in der Produktion: Caddy nimmt HTTPS an und reicht per HTTP an Next weiter. Die Umschreibungen im Proxy müssen
  // intern bleiben – sonst leitet Next per HTTPS an sich selbst weiter und antwortet mit 500 (Ausfall 31.10.2026).
  const port = new URL(E2E.baseURL).port;
  const as = (host: string) => ({ headers: { host: `${host}:${port}`, "x-forwarded-proto": "https" }, maxRedirects: 0 });
  const login = await request.get(`${E2E.baseURL}/anmelden`, as(E2E.portalHostname));
  expect(login.status()).toBe(200);
  expect(await login.text()).toContain("Kundenportal");
  // Ohne Sitzung führt jede andere Seite zur Anmeldung – nicht zu einem Fehler.
  for (const path of ["/", "/tickets", "/gibt-es-nicht"]) expect((await request.get(`${E2E.baseURL}${path}`, as(E2E.portalHostname))).status()).toBe(307);
});
