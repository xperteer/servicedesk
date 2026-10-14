import { expect, test, type Page } from "@playwright/test";
import { createTicket, login, pick } from "./helpers";

/** Ticketliste in zweizeiliger Darstellung: Umschalter, Speicherung je Benutzer, Auswahl, Massenaktionen, Öffnen, Sortieren. */

const views = (page: Page) => page.getByRole("navigation", { name: "Ticketansichten" });
const switcher = (page: Page) => page.getByRole("radiogroup", { name: "Darstellung der Ticketliste" });
const list = (page: Page) => page.getByRole("list", { name: "Tickets" });
const items = (page: Page, text: string) => list(page).getByRole("listitem").filter({ hasText: text });

async function showAll(page: Page, search?: string) {
  await views(page).getByRole("button", { name: /Alle Tickets/ }).click();
  await expect(page.getByRole("heading", { name: "Alle Tickets" })).toBeVisible();
  if (search) {
    await page.getByLabel("In dieser Ansicht suchen").fill(search);
    await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBe(search);
  }
}

test.describe("Ticketliste zweizeilig", () => {
  test("Umschalter: Tabelle als Vorgabe, Wahl bleibt nach dem Neuladen und gilt je Benutzer", async ({ page }) => {
    await login(page, "admin");
    await page.goto("/tickets");
    await showAll(page);
    const table = switcher(page).getByRole("radio", { name: "Tabelle" });
    const twoLine = switcher(page).getByRole("radio", { name: "Zweizeilig" });
    await expect(table).toHaveAttribute("aria-checked", "true");
    await expect(page.locator("table")).toBeVisible();
    await expect(list(page)).toHaveCount(0);

    await twoLine.click();
    await expect(twoLine).toHaveAttribute("aria-checked", "true");
    await expect(page.locator("table")).toHaveCount(0);
    await expect(items(page, "B1if: Deadlock")).toBeVisible();
    // Zeile 2: Kunde und letzte Aktivität.
    await expect(items(page, "B1if: Deadlock")).toContainText(/GmbH|AG/);

    await page.reload();
    await expect(switcher(page).getByRole("radio", { name: "Zweizeilig" })).toHaveAttribute("aria-checked", "true");
    await expect(list(page)).toBeVisible();

    // Tastatur: Pfeiltasten wechseln innerhalb der Radiogruppe.
    await switcher(page).getByRole("radio", { name: "Zweizeilig" }).focus();
    await page.keyboard.press("ArrowLeft");
    await expect(table).toHaveAttribute("aria-checked", "true");
    await expect(table).toBeFocused();
    await expect(page.locator("table")).toBeVisible();
    await page.keyboard.press("ArrowRight");
    await expect(twoLine).toHaveAttribute("aria-checked", "true");
    await expect(list(page)).toBeVisible();

    // Ein anderer Benutzer im selben Browser sieht seine eigene Wahl (hier: die Vorgabe).
    await login(page, "agent");
    await page.reload();
    await expect(switcher(page).getByRole("radio", { name: "Tabelle" })).toHaveAttribute("aria-checked", "true");
    await login(page, "admin");
    await page.reload();
    await expect(switcher(page).getByRole("radio", { name: "Zweizeilig" })).toHaveAttribute("aria-checked", "true");
  });

  test("Auswahl, Massenaktion und Löschen; Papierkorb mit Löschangaben in Zeile 2", async ({ page }) => {
    await login(page, "admin");
    const stamp = `E2E Zweizeilig Masse ${Date.now()}`;
    const a = await createTicket(page, { customer: "Hansen Elektrotechnik GmbH", subject: `${stamp} A`, description: "A" });
    const b = await createTicket(page, { customer: "Hansen Elektrotechnik GmbH", subject: `${stamp} B`, description: "B" });
    await page.goto("/tickets");
    await switcher(page).getByRole("radio", { name: "Zweizeilig" }).click();
    await showAll(page, stamp);
    await expect(items(page, stamp)).toHaveCount(2);

    await page.getByRole("checkbox", { name: `Ticket ${a} auswählen` }).click();
    await page.getByRole("checkbox", { name: `Ticket ${b} auswählen` }).click();
    const bulk = page.getByRole("toolbar", { name: "Massenaktionen" });
    await expect(bulk).toContainText("2 Tickets ausgewählt");
    await expect(items(page, stamp).first()).toHaveAttribute("data-selected", "true");

    await pick(page, "Priorität für Auswahl setzen", "Dringend");
    await expect(items(page, `${stamp} A`)).toContainText("Dringend");
    await expect(items(page, `${stamp} B`)).toContainText("Dringend");

    await page.getByRole("checkbox", { name: "Alle Tickets dieser Seite auswählen" }).click();
    await expect(bulk).toContainText("2 Tickets ausgewählt");
    await bulk.getByRole("button", { name: "Löschen" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "In den Papierkorb" }).click();
    await expect(page.getByText("Keine Tickets für diese Filter")).toBeVisible();

    // Papierkorb: Zeitpunkt, Benutzer und Termin der endgültigen Löschung stehen in Zeile 2.
    await views(page).getByRole("button", { name: /^Papierkorb/ }).click();
    await expect(page.getByRole("heading", { name: "Papierkorb" })).toBeVisible();
    await page.getByLabel("In dieser Ansicht suchen").fill(stamp);
    await expect(items(page, stamp)).toHaveCount(2);
    const purgeDate = new Date(Date.now() + 30 * 86_400_000).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Berlin" });
    await expect(items(page, `${stamp} A`)).toContainText(`Endgültig am ${purgeDate}`);
    await expect(items(page, `${stamp} A`)).toContainText("Gelöscht");
    await expect(items(page, `${stamp} A`)).toContainText("Alex Demo");

    // Kontextmenü im Papierkorb: Wiederherstellen.
    await items(page, `${stamp} A`).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Wiederherstellen" }).click();
    await expect(items(page, stamp)).toHaveCount(1);
    await page.getByRole("checkbox", { name: `Ticket ${b} auswählen` }).click();
    await page.getByRole("toolbar", { name: "Massenaktionen" }).getByRole("button", { name: "Wiederherstellen" }).click();
    await expect(page.getByText("Keine gelöschten Tickets für diese Filter")).toBeVisible();
  });

  test("Öffnen per Klick und Tastatur, Kontextmenü, Sortierung ohne Tabellenkopf", async ({ page }) => {
    await login(page, "admin");
    const stamp = `E2E Zweizeilig Öffnen ${Date.now()}`;
    const a = await createTicket(page, { customer: "Nordwind Logistik AG", subject: `${stamp} A`, description: "A" });
    const b = await createTicket(page, { customer: "Nordwind Logistik AG", subject: `${stamp} B`, description: "B" });
    await page.goto("/tickets");
    await switcher(page).getByRole("radio", { name: "Zweizeilig" }).click();
    await showAll(page, stamp);
    await expect(items(page, stamp)).toHaveCount(2);

    // Sortierung über die Auswahl „Sortieren nach“ und die Richtungsschaltfläche.
    await pick(page, "Sortieren nach", "Nummer");
    await expect.poll(() => new URL(page.url()).searchParams.get("sort")).toBe("number");
    await expect(list(page).getByRole("listitem").first()).toContainText(`#${a}`);
    await page.getByRole("button", { name: /Aufsteigend sortiert/ }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get("dir")).toBe("desc");
    await expect(list(page).getByRole("listitem").first()).toContainText(`#${b}`);

    // Kontextmenü: „Mir zuweisen“ ist für eigene Tickets gesperrt, „Ticket öffnen“ öffnet einen Tab.
    await items(page, `${stamp} A`).click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "Mir zuweisen" })).toBeVisible();
    await page.getByRole("menuitem", { name: "Ticket öffnen" }).click();
    await page.waitForURL(new RegExp(`/tickets/${a}$`));
    await expect(page.getByRole("tab", { name: new RegExp(`#${a}`) })).toBeVisible();

    // Zurück zur Liste (Darstellung bleibt), Öffnen über Tastatur j/k und Enter.
    await page.goBack();
    await expect(items(page, stamp)).toHaveCount(2);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("j");
    await expect(list(page).getByRole("listitem").first()).toHaveAttribute("data-focused", "true");
    await page.keyboard.press("j");
    await page.keyboard.press("k");
    await page.keyboard.press("x");
    await expect(page.getByRole("toolbar", { name: "Massenaktionen" })).toContainText("1 Ticket ausgewählt");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("toolbar", { name: "Massenaktionen" })).toHaveCount(0);
    await page.keyboard.press("Enter");
    await page.waitForURL(new RegExp(`/tickets/${b}$`));

    // Klick auf den Betreff.
    await page.goBack();
    await items(page, `${stamp} A`).getByRole("link", { name: `${stamp} A` }).click();
    await page.waitForURL(new RegExp(`/tickets/${a}$`));
    await expect(page.getByRole("heading", { name: `${stamp} A` })).toBeVisible();
  });
});
