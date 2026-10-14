import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { companyContact, personContact } from "../support/fake-lexware";
import { E2E } from "./support/config";
import { login } from "./helpers";

/** Steuerung des Lexware-Nachbaus im Hilfsprozess (`support/mail-stack.ts`). */
async function lexware<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${E2E.controlURL}/lexware${path}`, { method, headers: body === undefined ? undefined : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!res.ok) throw new Error(`Steuerung ${method} /lexware${path}: ${res.status}`);
  return (await res.json()) as T;
}

const openLexwareAdmin = async (page: Page) => {
  await page.goto("/admin");
  await page.getByRole("tab", { name: "Lexware Office", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Lexware Office", exact: true })).toBeVisible();
};

test.describe("Verwaltung: Lexware Office", () => {
  test.beforeEach(async ({ page }) => {
    await lexware("POST", "/reset");
    await login(page, "admin");
  });

  test.afterEach(async ({ page }) => {
    // Auch nach einem Fehlschlag: ohne Schlüssel und ausgeschaltet für die übrigen Tests.
    await page.request.patch("/api/v1/admin/lexware", { data: { apiKey: null } });
    await lexware("POST", "/reset");
  });

  test("Schlüssel hinterlegen, Verbindung testen, jetzt abgleichen – Kunden erscheinen", async ({ page }) => {
    const stamp = Date.now();
    const company = companyContact({
      id: randomUUID(),
      name: `Lexware Testkunde ${stamp} GmbH`,
      number: 90001,
      emails: { business: [`info@lw${stamp}.example`] },
      persons: [{ firstName: "Lena", lastName: "Lexware", emailAddress: `lena@lw${stamp}.example`, primary: true }],
      billing: { street: "Testweg 7", zip: "20095", city: "Hamburg" },
      phone: "+49 40 123456",
    });
    await lexware("POST", "/contacts", { contacts: [company, personContact({ firstName: "Paul", lastName: `Privat${stamp}` })] });
    const { apiKey } = await lexware<{ apiKey: string }>("GET", "/state");

    await openLexwareAdmin(page);
    await expect(page.getByTestId("lexware-key-state")).toHaveText("Nicht hinterlegt");
    await expect(page.getByText("Ausgeschaltet", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Jetzt abgleichen" })).toBeDisabled();

    // Speichern: danach nur noch „hinterlegt, endet auf …“ – der Schlüssel selbst erscheint nirgends.
    await page.getByLabel("API-Schlüssel", { exact: true }).fill(apiKey);
    await page.getByRole("button", { name: "Schlüssel speichern" }).click();
    await expect(page.getByText("API-Schlüssel gespeichert", { exact: true })).toBeVisible();
    await expect(page.getByTestId("lexware-key-state")).toContainText(`Hinterlegt, endet auf „…${apiKey.slice(-4)}“`);
    await expect(page.getByLabel("Neuer API-Schlüssel (ersetzt den hinterlegten)")).toHaveValue("");
    await expect(page.getByText("Eingeschaltet", { exact: true })).toBeVisible();
    expect(await page.content()).not.toContain(apiKey);
    const settings = await page.request.get("/api/v1/admin/lexware");
    expect(await settings.text()).not.toContain(apiKey);

    // Verbindungstest gegen den Nachbau.
    await page.getByRole("button", { name: "Verbindung testen" }).click();
    const result = page.getByRole("status", { name: "Ergebnis des Verbindungstests" });
    await expect(result).toContainText("Verbindungstest bestanden");
    await expect(result.locator('li[data-step="Anmeldung"]')).toContainText("Verbunden mit „xperteer GmbH (Testmandant)“");
    await expect(result.locator('li[data-step="Kontakte lesen"]')).toContainText("2 Kontakte mit Kundenrolle");

    // Abgleich: eine Firma neu, die Privatperson übersprungen.
    await page.getByRole("button", { name: "Jetzt abgleichen" }).click();
    await expect(page.getByText("Abgleich abgeschlossen: 1 neu, 0 aktualisiert")).toBeVisible({ timeout: 20_000 });
    const run = page.getByRole("status", { name: "Ergebnis des letzten Abgleichs" });
    await expect(run).toContainText("von Hand gestartet");
    await expect(run.locator('li[data-count="created"]')).toHaveText("1 neu");
    await expect(run.locator('li[data-count="updated"]')).toHaveText("0 aktualisiert");
    await expect(run.locator('li[data-count="skipped"]')).toHaveText("1 übersprungen");
    await expect(run.locator('li[data-count="errors"]')).toHaveText("0 Fehler");
    await expect(run).toContainText("Ansprechpartner: 1 neu");
    await expect(page.getByText("Keiner – der letzte Abgleich war vollständig.")).toBeVisible();

    // Der Kunde erscheint in der Kundenliste und auf seiner Seite – mit Herkunft und Ansprechpartner.
    await page.goto("/customers");
    await page.getByRole("textbox", { name: "Kunden suchen" }).fill(`Testkunde ${stamp}`);
    await page.getByRole("link", { name: new RegExp(`Lexware Testkunde ${stamp} GmbH`) }).first().click();
    await expect(page.getByRole("heading", { name: `Lexware Testkunde ${stamp} GmbH` })).toBeVisible();
    await expect(page.getByText("Kundennummer 90001", { exact: false })).toBeVisible();
    await expect(page.getByText("Aus Lexware Office (Kunde 90001)")).toBeVisible();
    await expect(page.getByText(`lena@lw${stamp}.example`)).toBeVisible();
    await expect(page.getByText(`Privat${stamp}`)).toHaveCount(0);

    // Zweiter Lauf: nichts Neues.
    await openLexwareAdmin(page);
    await page.getByRole("button", { name: "Jetzt abgleichen" }).click();
    await expect(page.getByText("Abgleich abgeschlossen: 0 neu, 0 aktualisiert")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("status", { name: "Ergebnis des letzten Abgleichs" }).locator('li[data-count="unchanged"]')).toHaveText("1 unverändert");
  });

  test("ungültiger Schlüssel: Verbindungstest und Abgleich melden „API-Schlüssel ungültig“", async ({ page }) => {
    await openLexwareAdmin(page);
    await page.getByLabel("API-Schlüssel", { exact: true }).fill("falscher-schluessel-0000");
    await page.getByRole("button", { name: "Schlüssel speichern" }).click();
    await expect(page.getByTestId("lexware-key-state")).toContainText("endet auf „…0000“");

    await page.getByRole("button", { name: "Verbindung testen" }).click();
    const result = page.getByRole("status", { name: "Ergebnis des Verbindungstests" });
    await expect(result).toContainText("Verbindungstest fehlgeschlagen");
    await expect(result.locator('li[data-step="Anmeldung"]')).toContainText("API-Schlüssel ungültig");

    await page.getByRole("button", { name: "Jetzt abgleichen" }).click();
    await expect(page.getByRole("status", { name: "Ergebnis des letzten Abgleichs" })).toContainText("abgebrochen");
    await expect(page.locator("dd").filter({ hasText: /^API-Schlüssel ungültig/ })).toBeVisible();

    // Ausschalten mit Rückfrage, Schlüssel entfernen.
    await page.getByRole("button", { name: "Abgleich ausschalten" }).click();
    await page.getByRole("button", { name: "Abgleich ausschalten" }).last().click();
    await expect(page.getByText("Ausgeschaltet", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Jetzt abgleichen" })).toBeDisabled();
    await page.getByRole("button", { name: "Schlüssel entfernen" }).click();
    await page.getByRole("button", { name: "Schlüssel entfernen" }).last().click();
    await expect(page.getByTestId("lexware-key-state")).toHaveText("Nicht hinterlegt");
  });
});
