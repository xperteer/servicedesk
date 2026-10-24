import { expect, test, type Page } from "@playwright/test";
import { login } from "./helpers";
import { E2E } from "./support/config";

/**
 * Mehrsprachigkeit der Kundenkommunikation: Sprache am Ansprechpartner, englische Fassung der Eingangsbestätigung
 * (Vorschau mit „RE:“), Betreff-Präfix und Signatur der Antwort an einen englischsprachigen Ansprechpartner, Kundenportal
 * in der Sprache des Ansprechpartners mit Umschalter.
 */

const PORTAL = E2E.portalURL;
const stamp = Date.now();
const email = `e2e.english.${stamp}@baeckerei-schmitt.example`;

async function organizationId(page: Page, name: string): Promise<string> {
  const res = await page.request.get(`/api/v1/organizations?q=${encodeURIComponent(name)}`);
  const list = (await res.json()) as { id: string; name: string }[] | { items: { id: string; name: string }[] };
  return (Array.isArray(list) ? list : list.items).find((o) => o.name.startsWith(name))!.id;
}

test.describe.serial("Sprachen", () => {
  let contactId = "";
  let orgId = "";

  test.afterAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, "admin");
    await page.request.patch("/api/v1/admin/mail/settings", { data: { acknowledgementHtmlEn: null, signatureHtmlEn: null } });
    if (contactId) await page.request.patch(`/api/v1/contacts/${contactId}`, { data: { isActive: false, portalAccess: false } });
    await page.close();
  });

  test("Ansprechpartner auf Englisch; Eingangsbestätigung mit englischer Fassung und Vorschau „RE:“", async ({ page }) => {
    await login(page, "admin");
    orgId = await organizationId(page, "Bäckerei Schmitt");
    // Ansprechpartner über den Dialog anlegen – mit Sprache.
    await page.goto(`/customers/${orgId}`);
    await page.getByRole("button", { name: "Ansprechpartner", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Neuer Ansprechpartner" });
    await dialog.getByLabel("Vorname").fill("Emma");
    await dialog.getByLabel("Nachname").fill(`English ${stamp}`);
    await dialog.getByRole("textbox", { name: "E-Mail", exact: true }).fill(email);
    await expect(dialog.getByLabel("Sprache des Ansprechpartners")).toContainText("Wie der Kunde (Deutsch)");
    await dialog.getByLabel("Sprache des Ansprechpartners").selectOption("EN");
    await dialog.getByLabel("Zugang zum Kundenportal").check();
    await dialog.getByRole("button", { name: "Ansprechpartner anlegen" }).click();
    const row = page.getByRole("row", { name: new RegExp(`Emma English ${stamp}`) });
    await expect(row).toContainText("EN");
    const org = (await (await page.request.get(`/api/v1/organizations/${orgId}`)).json()) as { contacts: { id: string; email: string | null; language: string | null }[] };
    const contact = org.contacts.find((c) => c.email === email)!;
    expect(contact.language).toBe("EN");
    contactId = contact.id;

    // Verwaltung → E-Mail → Eingangsbestätigung: englische Fassung aus dem Vorschlag, Vorschau mit „RE:“.
    await page.goto("/admin");
    await page.getByRole("tab", { name: "E-Mail", exact: true }).click();
    const panel = page.locator("section").filter({ has: page.getByRole("heading", { name: "Eingangsbestätigung", exact: true }) });
    await panel.getByRole("tab", { name: /Englisch/ }).click();
    await expect(panel.getByTestId("ack-preview")).toContainText("Keine englische Fassung");
    await panel.getByRole("button", { name: "Englischen Vorschlag einfügen" }).click();
    const preview = panel.getByTestId("ack-preview");
    await expect(preview).toContainText("RE: Delivery note does not print [SD-1042]");
    await expect(preview).toContainText("thank you for your message");
    await expect(preview).toContainText("within 4 hours (business hours: Mon–Fri 8:00–17:00)");
    await panel.getByRole("button", { name: "Text speichern" }).click();
    await expect(page.getByText("Text der Eingangsbestätigung gespeichert")).toBeVisible();
    const settings = await (await page.request.get("/api/v1/admin/mail/settings")).json();
    expect(settings.acknowledgement.bodyHtmlEn).toContain("thank you for your message");
    // Deutsch bleibt unverändert.
    await panel.getByRole("tab", { name: "Deutsch" }).click();
    await expect(panel.getByTestId("ack-preview")).toContainText("AW: Lieferschein wird nicht gedruckt [SD-1042]");
  });

  test("Antwort an den englischsprachigen Ansprechpartner: „RE:“, Sprache am Betreff, englische Signatur", async ({ page }) => {
    await login(page, "admin");
    await page.request.patch("/api/v1/admin/mail/settings", { data: { signatureHtmlEn: "<p>Kind regards<br>{{agent.name}}</p>" } });
    const created = await page.request.post("/api/v1/tickets", { data: { subject: `Printer offline ${stamp}`, descriptionHtml: "<p>The printer in the bakery is offline.</p>", organizationId: orgId, contactId } });
    expect(created.ok(), await created.text()).toBeTruthy();
    const { number } = (await created.json()) as { number: number };
    // Erste Antwort per E-Mail: beginnt den Verlauf.
    const reply = await page.request.post(`/api/v1/tickets/${number}/comments`, { data: { kind: "PUBLIC_REPLY", bodyHtml: "<p>We are looking into it.</p>", attachmentIds: [], email: { send: true, to: [email], cc: [] } } });
    expect(reply.ok(), await reply.text()).toBeTruthy();

    await page.goto(`/tickets/${number}`);
    await expect(page.getByTestId("subject-preview")).toHaveText(`RE: Printer offline ${stamp} [SD-${number}]`);
    await expect(page.locator("[data-mail-language]")).toHaveText("Englisch");
    await page.getByRole("button", { name: "Signatur wird angehängt" }).click();
    await expect(page.getByRole("region", { name: "Vorschau der Signatur" })).toContainText("Kind regards");
  });

  test("Kundenportal: englisch für den englischsprachigen Ansprechpartner, Umschalter auf Deutsch und zurück", async ({ page }) => {
    await page.goto(`${PORTAL}/anmelden`);
    const status = await page.evaluate(async (address) => (await fetch("/api/portal/auth/dev-login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: address }) })).status, email);
    expect(status).toBe(200);
    await page.goto(`${PORTAL}/`);
    await expect(page.getByRole("heading", { name: /^Good (morning|afternoon|evening), Emma$/ })).toBeVisible();
    await expect(page.getByRole("link", { name: "New ticket" }).first()).toBeVisible();
    await expect(page.getByRole("tab", { name: /Open/ })).toBeVisible();
    await expect(page.getByText(`Printer offline ${stamp}`)).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "de");
    await expect(page.locator("[lang=en]").first()).toBeAttached();

    // Ticket auf Englisch.
    await page.getByText(`Printer offline ${stamp}`).click();
    await expect(page.getByRole("button", { name: "Send reply" })).toBeVisible();
    await expect(page.getByText("Problem solved", { exact: true })).toBeVisible();

    // Umschalten auf Deutsch – die Wahl gilt auch nach dem Neuladen.
    await page.getByRole("group", { name: "Language" }).getByRole("button", { name: "DE" }).click();
    await expect(page.getByRole("button", { name: "Antwort senden" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("button", { name: "Antwort senden" })).toBeVisible();
    await page.getByRole("group", { name: "Sprache" }).getByRole("button", { name: "EN" }).click();
    await expect(page.getByRole("button", { name: "Send reply" })).toBeVisible();

    // Anmeldeseite in der gewählten Sprache.
    await page.evaluate(() => fetch("/api/portal/auth/logout", { method: "POST" }));
    await page.goto(`${PORTAL}/anmelden`);
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await page.getByRole("group", { name: "Language" }).getByRole("button", { name: "DE" }).click();
    await expect(page.getByRole("heading", { name: "Anmelden" })).toBeVisible();
  });
});
