import { expect, test, type Page } from "@playwright/test";
import { composer, createTicket, login } from "./helpers";

// Regeln (Verwaltung → „Regeln“) und Makros im Ticket – Desktop und Smartphone.

const openRules = async (page: Page) => {
  await page.goto("/admin");
  await page.getByRole("tab", { name: "Regeln", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Regeln", exact: true })).toBeVisible();
};

type TicketJson = { status: string; priority: string; tags: string[] };
const ticketJson = async (page: Page, number: number) => (await (await page.request.get(`/api/v1/tickets/${number}`)).json()) as TicketJson;

test.describe("Regeln und Makros", () => {
  test.beforeEach(async ({ page }) => {
    await login(page, "admin");
  });

  test("Regel im Editor anlegen und testen; ein neues Ticket wird durch die Regel geändert – sichtbar im Verlauf", async ({ page }) => {
    const stamp = Date.now();
    const word = `Stillstand${stamp}`;
    const name = `E2E Regel ${stamp}`;
    // Ein vorhandenes Ticket zum Testen.
    const probe = await createTicket(page, { customer: "Hansen Elektrotechnik GmbH", subject: `E2E Probe ${word}`, description: "Für den Test der Regel." });

    await openRules(page);
    // Die Vorschläge der Migration bzw. Demo-Daten sind ausgeschaltet.
    await expect(page.getByTestId("rule-row").filter({ hasText: "Dringend bei Systemstillstand" })).toContainText("ausgeschaltet");
    await page.getByRole("button", { name: "Regel anlegen" }).click();
    const dialog = page.getByRole("dialog", { name: "Regel anlegen" });
    await dialog.getByLabel("Name").fill(name);
    await expect(dialog.getByRole("combobox", { name: "Auslöser" })).toHaveValue("TICKET_CREATED");
    await dialog.getByRole("button", { name: "Bedingung", exact: true }).first().click();
    await dialog.getByLabel("Werte für „Betreff“").fill(word);
    await dialog.getByRole("combobox", { name: "Priorität", exact: true }).selectOption("URGENT");
    await dialog.getByRole("button", { name: "Aktion", exact: true }).click();
    await dialog.getByTestId("action-row").nth(1).getByRole("combobox", { name: "Aktion" }).selectOption("ADD_TAGS");
    await dialog.getByLabel("Tags", { exact: true }).fill("e2e-regel");

    // Testen ändert nichts: Bedingungen ✓, geplante Aktionen sichtbar.
    await dialog.getByLabel("Testen mit Ticket").fill(String(probe));
    await dialog.getByRole("button", { name: "Testen" }).click();
    const result = dialog.getByRole("region", { name: "Ergebnis des Tests" });
    await expect(result).toContainText("Die Regel würde jetzt ausgeführt.");
    await expect(result).toContainText("Priorität: Normal → Dringend");
    await expect(dialog.getByLabel("trifft zu")).toBeVisible();
    expect((await ticketJson(page, probe)).priority).toBe("NORMAL");

    await dialog.getByLabel("Regel ist eingeschaltet").check();
    await dialog.getByRole("button", { name: "Regel anlegen" }).click();
    await expect(dialog).toBeHidden();
    const row = page.getByTestId("rule-row").filter({ hasText: name });
    await expect(row.getByRole("switch")).toHaveAttribute("aria-checked", "true");

    // Neues Ticket: Der Worker wendet die Regel an; im Verlauf steht „Regel „…“ hat geändert“.
    const number = await createTicket(page, { customer: "Hansen Elektrotechnik GmbH", subject: `Produktion steht – ${word}`, description: "Bitte dringend melden." });
    await expect(async () => {
      expect(await ticketJson(page, number)).toMatchObject({ priority: "URGENT", tags: ["e2e-regel"] });
    }).toPass({ timeout: 20_000 });
    await page.reload();
    await expect(page.getByRole("list").getByText(`Regel „${name}“`).first()).toBeVisible();
    await expect(page.getByText("Priorität: Normal → Dringend")).toBeVisible();

    // Protokoll der Regel und Ausschalten.
    await openRules(page);
    await row.getByRole("button", { name: `Aktionen für „${name}“` }).click();
    await page.getByRole("menuitem", { name: "Letzte Ausführungen" }).click();
    const log = page.getByRole("dialog", { name: `Letzte Ausführungen: ${name}` });
    await expect(log).toContainText(`#${number}`);
    await expect(log).toContainText("Ausgeführt");
    await log.getByRole("button", { name: "Schließen" }).click();
    await row.getByRole("switch").click();
    await expect(row.getByRole("switch")).toHaveAttribute("aria-checked", "false");
  });

  test("Makro im Ticket: Felder werden gesetzt, der Text kommt nur als Entwurf in den Editor; Rückgängig und Taste M", async ({ page }) => {
    const number = await createTicket(page, { customer: "Hansen Elektrotechnik GmbH", subject: `E2E Makro ${Date.now()}`, description: "Fehlermeldung beim Buchen." });
    await page.getByRole("button", { name: "Makro anwenden", exact: true }).click();
    const picker = page.getByRole("dialog", { name: "Makro anwenden" });
    await picker.getByLabel("Makro suchen").fill("Screenshot");
    await picker.getByRole("option", { name: /Rückfrage: Screenshot erbeten/ }).click();
    await expect(picker).toBeHidden();
    await expect(page.getByText("Makro „Rückfrage: Screenshot erbeten“ angewendet")).toBeVisible();
    // Entwurf im Editor – gesendet wurde nichts.
    await expect(composer(page, "Öffentliche Antwort")).toContainText("damit wir das Verhalten nachvollziehen können");
    const timeline = (await (await page.request.get(`/api/v1/tickets/${number}/timeline`)).json()) as { comments: unknown[] };
    expect(timeline.comments).toHaveLength(1);
    await expect(async () => expect(await ticketJson(page, number)).toMatchObject({ status: "PENDING", tags: ["rueckfrage"] })).toPass();
    await expect(page.getByRole("combobox", { name: "Status", exact: true })).toContainText("Wartet auf Kunde");

    // Rückgängig: Tags wieder wie vorher („Neu“ lässt sich nicht wiederherstellen).
    await page.getByRole("button", { name: "Rückgängig" }).click();
    await expect(async () => expect((await ticketJson(page, number)).tags).toEqual([])).toPass();

    // Taste M öffnet die Auswahl (nicht beim Schreiben im Editor).
    await page.getByLabel("Verlauf", { exact: true }).click({ position: { x: 8, y: 8 } });
    await expect(composer(page, "Öffentliche Antwort")).not.toBeFocused();
    await page.keyboard.press("m");
    await expect(page.getByRole("dialog", { name: "Makro anwenden" })).toBeVisible();
    await page.keyboard.press("Escape");
  });

  test("Smartphone: Makro-Auswahl und Regel-Editor ohne waagerechtes Scrollen", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
    const number = await createTicket(page, { customer: "Hansen Elektrotechnik GmbH", subject: `E2E Makro mobil ${Date.now()}`, description: "Vom Smartphone." });
    await page.goto(`/tickets/${number}`);
    await page.getByRole("button", { name: "Makro anwenden", exact: true }).click();
    const picker = page.getByRole("dialog", { name: "Makro anwenden" });
    await expect(picker).toBeVisible();
    expect(await noOverflow()).toBe(true);
    await picker.getByRole("option", { name: /Eskalation an Entwicklung/ }).click();
    // Interne Notiz als Entwurf – der eingeklappte Editor öffnet sich.
    await expect(composer(page, "Interne Notiz")).toContainText("Eskalation an die Entwicklung");
    await expect(async () => expect(await ticketJson(page, number)).toMatchObject({ priority: "HIGH", tags: ["eskalation"] })).toPass();
    expect(await noOverflow()).toBe(true);

    await openRules(page);
    expect(await noOverflow()).toBe(true);
    await page.getByRole("button", { name: "Regel anlegen" }).click();
    await expect(page.getByRole("dialog", { name: "Regel anlegen" })).toBeVisible();
    expect(await noOverflow()).toBe(true);
  });
});
