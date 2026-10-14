import { expect, test, type Page } from "@playwright/test";
import { composer, createTicket, login } from "./helpers";

/** Papierkorb: Löschen aus dem Ticket und als Massenaktion, Ansicht „Papierkorb“, Wiederherstellen, endgültig löschen. */

const views = (page: Page) => page.getByRole("navigation", { name: "Ticketansichten" });
const trashNav = (page: Page) => views(page).getByRole("button", { name: /^Papierkorb/ });
const rows = (page: Page, text: string) => page.locator("tbody tr").filter({ hasText: text });

async function showAll(page: Page, search: string) {
  await page.goto("/tickets");
  await views(page).getByRole("button", { name: /Alle Tickets/ }).click();
  await expect(page.getByRole("heading", { name: "Alle Tickets" })).toBeVisible();
  await searchFor(page, search);
}

/** Suchtext eingeben und warten, bis er übernommen ist (die Liste übernimmt ihn verzögert in die Adresse – erst danach auswählen). */
async function searchFor(page: Page, text: string) {
  await page.getByLabel("In dieser Ansicht suchen").fill(text);
  await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBe(text);
}

test.describe("Papierkorb", () => {
  test("Löschen im Ticket: Rückfrage, Papierkorb mit Hinweis und Schreibschutz, Wiederherstellen", async ({ page }) => {
    await login(page, "agent");
    const subject = `E2E Papierkorb Einzel ${Date.now()}`;
    const number = await createTicket(page, { customer: "Nordwind Logistik AG", subject, description: "Versehentlich doppelt angelegt." });

    // Abbrechen löscht nichts.
    await page.getByRole("button", { name: "Weitere Aktionen" }).click();
    await page.getByRole("menuitem", { name: "Löschen" }).click();
    const ask = page.getByRole("alertdialog", { name: `Ticket #${number} löschen?` });
    await expect(ask).toContainText("nach 30 Tagen endgültig gelöscht");
    await ask.getByRole("button", { name: "Abbrechen" }).click();
    await expect(page.getByRole("heading", { name: subject })).toBeVisible();

    await page.getByRole("button", { name: "Weitere Aktionen" }).click();
    await page.getByRole("menuitem", { name: "Löschen" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "In den Papierkorb" }).click();
    await expect(page.getByText(`Ticket #${number} in den Papierkorb verschoben`)).toBeVisible();
    await expect(page).toHaveURL(/\/tickets(\?.*)?$/);
    await expect(page.getByRole("tab", { name: new RegExp(`#${number}`) })).toHaveCount(0);

    // In keiner Liste mehr – nur im Papierkorb, mit Termin der endgültigen Löschung.
    await showAll(page, subject);
    await expect(page.getByText("Keine Tickets für diese Filter")).toBeVisible();
    await trashNav(page).click();
    await expect(page.getByRole("heading", { name: "Papierkorb" })).toBeVisible();
    await expect(page.getByText("Gelöschte Tickets werden nach 30 Tagen endgültig gelöscht.")).toBeVisible();
    const purgeDate = new Date(Date.now() + 30 * 86_400_000).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Berlin" });
    await expect(rows(page, subject)).toContainText(purgeDate);
    await expect(rows(page, subject)).toContainText("Kim Beispiel");

    // Direkt geöffnet: Hinweis, schreibgeschützt (kein Editor, keine Zeiterfassung, Eigenschaften gesperrt).
    await rows(page, subject).getByRole("link", { name: subject }).click();
    const banner = page.getByRole("region", { name: "Papierkorb" });
    await expect(banner).toContainText(`Im Papierkorb – wird am ${purgeDate} endgültig gelöscht.`);
    await expect(banner).toContainText("von Kim Beispiel");
    await expect(composer(page, "Öffentliche Antwort")).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Zeiterfassung" })).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "Status", exact: true })).toBeDisabled();
    await expect(banner.getByRole("button", { name: "Endgültig löschen" })).toHaveCount(0); // nur Administratoren
    expect((await page.request.patch(`/api/v1/tickets/${number}`, { data: { priority: "HIGH" } })).status()).toBe(409);
    expect((await page.request.post(`/api/v1/tickets/${number}/purge`)).status()).toBe(403);

    await banner.getByRole("button", { name: "Wiederherstellen" }).click();
    await expect(page.getByText(`Ticket #${number} wiederhergestellt`)).toBeVisible();
    await expect(banner).toHaveCount(0);
    await expect(composer(page, "Öffentliche Antwort")).toBeVisible();
    await showAll(page, subject);
    await expect(rows(page, subject)).toHaveCount(1);
  });

  test("Massenaktion: mehrere löschen, im Papierkorb wiederherstellen und endgültig löschen", async ({ page }) => {
    await login(page, "admin");
    const stamp = Date.now();
    const a = await createTicket(page, { customer: "Hansen Elektrotechnik GmbH", subject: `E2E Papierkorb Masse ${stamp} A`, description: "A" });
    const b = await createTicket(page, { customer: "Hansen Elektrotechnik GmbH", subject: `E2E Papierkorb Masse ${stamp} B`, description: "B" });
    const c = await createTicket(page, { customer: "Hansen Elektrotechnik GmbH", subject: `E2E Papierkorb Masse ${stamp} C`, description: "C" });

    await showAll(page, `E2E Papierkorb Masse ${stamp}`);
    await expect(page.locator("tbody tr")).toHaveCount(3);
    await page.getByLabel("Alle Tickets dieser Seite auswählen").check();
    const toolbar = page.getByRole("toolbar", { name: "Massenaktionen" });
    await toolbar.getByRole("button", { name: "Löschen" }).click();
    const ask = page.getByRole("alertdialog", { name: "3 Tickets löschen?" });
    await expect(ask).toContainText("Die Tickets kommen in den Papierkorb");
    await ask.getByRole("button", { name: "In den Papierkorb" }).click();
    await expect(page.getByText("3 Tickets in den Papierkorb verschoben")).toBeVisible();
    await expect(page.getByText("Keine Tickets für diese Filter")).toBeVisible();

    // Papierkorb: Zähler in der Navigation, Suche, Wiederherstellen per Auswahl.
    await expect(trashNav(page)).toContainText(/\d+/);
    await trashNav(page).click();
    await searchFor(page, `E2E Papierkorb Masse ${stamp}`);
    await expect(page.locator("tbody tr")).toHaveCount(3);
    await rows(page, `Masse ${stamp} A`).getByLabel(`Ticket ${a} auswählen`).check();
    const trashBar = page.getByRole("toolbar", { name: "Massenaktionen" });
    await expect(trashBar.getByRole("button", { name: "Löschen", exact: true })).toHaveCount(0);
    await trashBar.getByRole("button", { name: "Wiederherstellen" }).click();
    await expect(page.getByText("1 Ticket wiederhergestellt")).toBeVisible();
    await expect(page.locator("tbody tr")).toHaveCount(2);

    // Endgültig löschen (nur Administratoren) – mit Rückfrage.
    await page.getByLabel("Alle Tickets dieser Seite auswählen").check();
    await trashBar.getByRole("button", { name: "Endgültig löschen" }).click();
    await page.getByRole("alertdialog", { name: "2 Tickets endgültig löschen?" }).getByRole("button", { name: "Endgültig löschen" }).click();
    await expect(page.getByText("2 Tickets endgültig gelöscht")).toBeVisible();
    await expect(page.getByText("Keine gelöschten Tickets für diese Filter")).toBeVisible();
    expect((await page.request.get(`/api/v1/tickets/${b}`)).status()).toBe(404);
    expect((await page.request.get(`/api/v1/tickets/${c}`)).status()).toBe(404);

    // Das wiederhergestellte Ticket ist wieder in den Listen.
    await showAll(page, `E2E Papierkorb Masse ${stamp}`);
    await expect(rows(page, `Masse ${stamp} A`)).toHaveCount(1);
  });

  test("Tickets mit Zeitbuchungen lassen sich nicht löschen – mit klarer Meldung", async ({ page }) => {
    await login(page, "admin");
    const number = await createTicket(page, { customer: "Bäckerei Schmitt & Söhne KG", subject: `E2E Papierkorb Zeit ${Date.now()}`, description: "Mit Zeitbuchung." });
    const ticket = (await (await page.request.get(`/api/v1/tickets/${number}`)).json()) as { id: string };
    const meta = (await (await page.request.get("/api/v1/meta")).json()) as { serviceTypes: { id: string; name: string }[] };
    const created = await page.request.post("/api/v1/time-entries", { data: { ticketId: ticket.id, serviceTypeId: meta.serviceTypes[0]!.id, workDate: new Date().toISOString().slice(0, 10), durationMinutes: 15, billable: false, description: "Analyse" } });
    expect(created.ok()).toBeTruthy();
    await page.reload();
    await page.getByRole("button", { name: "Weitere Aktionen" }).click();
    await page.getByRole("menuitem", { name: "Löschen" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "In den Papierkorb" }).click();
    await expect(page.getByText(`Ticket #${number} hat eine Zeitbuchung und kann nicht gelöscht werden.`)).toBeVisible();
    await expect(page.getByRole("region", { name: "Papierkorb" })).toHaveCount(0);
  });
});
