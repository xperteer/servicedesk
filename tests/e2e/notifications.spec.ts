import { expect, test, type Page } from "@playwright/test";
import { composer, createTicket, login } from "./helpers";
import { mail } from "./support/mail";

// Benachrichtigungen (Mein Profil), @Erwähnungen, Anwesenheit im Ticket und „Später senden“ – siehe docs/BENACHRICHTIGUNGEN.md.

const bell = (page: Page) => page.getByRole("button", { name: /^Benachrichtigungen/ });

test.describe("Benachrichtigungen", () => {
  test("Mein Profil: Kanäle und Ruhezeit speichern, Testbenachrichtigung in der Glocke und per E-Mail", async ({ page }) => {
    await login(page, "agent");
    await page.goto("/tickets");
    await page.getByRole("button", { name: "Benutzermenü Kim Beispiel" }).click();
    await page.getByRole("menuitem", { name: "Mein Profil · Benachrichtigungen" }).click();
    await expect(page).toHaveURL(/\/profile$/);
    await expect(page.getByRole("heading", { name: "Mein Profil" })).toBeVisible();

    // Vorgaben: Push für Zuweisungen, keine E-Mails.
    await expect(page.getByLabel("Mir wurde ein Ticket zugewiesen: Push")).toBeChecked();
    await expect(page.getByLabel("Erwähnung in einer internen Notiz: E-Mail")).not.toBeChecked();
    await page.getByLabel("Erwähnung in einer internen Notiz: E-Mail").check();
    await page.getByLabel("Neues Ticket per E-Mail: in der Anwendung").uncheck();
    const quiet = page.getByRole("region", { name: "Ruhezeit" });
    await quiet.getByText("Täglich von").click();
    await quiet.getByLabel("Ruhezeit von").fill("21:30");
    await quiet.getByText("Am Wochenende").click();
    await expect(page.getByText("Ungespeicherte Änderungen")).toBeVisible();
    await page.getByRole("button", { name: "Einstellungen speichern" }).click();
    await expect(page.getByText("Einstellungen gespeichert")).toBeVisible();

    await page.reload();
    await expect(page.getByLabel("Erwähnung in einer internen Notiz: E-Mail")).toBeChecked();
    await expect(page.getByLabel("Neues Ticket per E-Mail: in der Anwendung")).not.toBeChecked();
    await expect(page.getByRole("region", { name: "Ruhezeit" }).getByLabel("Ruhezeit von")).toHaveValue("21:30");
    // Web Push ist eingerichtet; in der Testumgebung ist noch kein Gerät angemeldet.
    await expect(page.getByText("Noch kein Gerät angemeldet.")).toBeVisible();
    await expect(page.getByText(/nur als App auf dem Home-Bildschirm/)).toBeVisible();

    await page.getByRole("button", { name: "Testbenachrichtigung senden" }).click();
    await expect(page.getByText(/Testbenachrichtigung unterwegs: in der Anwendung, per E-Mail/)).toBeVisible();
    await mail.runJob("notifications.deliver");
    await expect.poll(async () => (await mail.directMails()).filter((m) => m.to.includes("agent@demo.xperteer.local")).map((m) => m.subject)).toContain("ServiceDesk: Testbenachrichtigung");
    await bell(page).click();
    await expect(page.getByRole("dialog").getByText("Testbenachrichtigung").first()).toBeVisible();
  });

  test("Verwaltung → SLA → Feiertage: Bundesland wählen und eigenen freien Tag eintragen", async ({ page }) => {
    await login(page, "admin");
    await page.goto("/admin");
    await page.getByRole("tab", { name: "SLA", exact: true }).click();
    const panel = page.getByRole("heading", { name: "Feiertage", exact: true }).locator("xpath=ancestor::section[1]");
    await expect(panel.getByText("Tag der Deutschen Einheit")).toBeVisible();
    await panel.getByLabel("Bundesland").selectOption("NW");
    await expect(panel.getByText("Fronleichnam", { exact: true })).toBeVisible();
    await panel.getByLabel("Datum").fill(`${new Date().getFullYear()}-12-24`);
    await panel.getByLabel("Bezeichnung").fill("Heiligabend");
    await panel.getByText("Jedes Jahr").click();
    await panel.getByRole("button", { name: "Freien Tag eintragen" }).click();
    await expect(panel.getByRole("list", { name: "Eigene freie Tage" })).toContainText("Heiligabend");
    await expect(panel.getByText(/Neuberechnung der Fristen offener Tickets ist vorgemerkt|Fristen zuletzt neu berechnet/)).toBeVisible();
  });
});

test.describe("@Erwähnungen", () => {
  test("Auswahl nach „@“ in der internen Notiz, Chip im Verlauf und Benachrichtigung des Erwähnten", async ({ browser, page }) => {
    await login(page, "admin");
    const subject = `E2E Erwähnung ${Date.now()}`;
    const number = await createTicket(page, { customer: "Nordwind Logistik AG", subject, description: "Bitte Kim fragen." });
    await page.getByRole("tab", { name: "Interne Notiz" }).click();
    const editor = composer(page, "Interne Notiz");
    await editor.click();
    await editor.pressSequentially("Bitte prüfen @Ki");
    const list = page.getByRole("listbox", { name: "Mitarbeiter erwähnen" });
    await expect(list.getByRole("option", { name: /Kim Beispiel/ })).toBeVisible();
    await page.keyboard.press("Enter");
    await editor.pressSequentially("danke");
    await expect(editor.locator('span[data-type="mention"]')).toHaveText("@Kim Beispiel");
    await page.getByRole("button", { name: "Notiz speichern" }).click();
    await expect(page.getByText("Notiz gespeichert")).toBeVisible();
    const chip = page.getByRole("article", { name: /Interne Notiz von Alex Demo/ }).locator('span[data-type="mention"]');
    await expect(chip).toHaveText("@Kim Beispiel");

    // In einer öffentlichen Antwort ist „@“ ein gewöhnliches Zeichen.
    await page.getByRole("tab", { name: "Öffentliche Antwort" }).click();
    await composer(page, "Öffentliche Antwort").pressSequentially("@Ki");
    await expect(page.getByRole("listbox", { name: "Mitarbeiter erwähnen" })).toHaveCount(0);

    const kim = await browser.newContext({ baseURL: test.info().project.use.baseURL, locale: "de-DE", timezoneId: "Europe/Berlin" });
    const kimPage = await kim.newPage();
    await login(kimPage, "agent");
    await kimPage.goto("/tickets");
    await bell(kimPage).click();
    const item = kimPage.getByRole("dialog").getByRole("button", { name: /Alex Demo hat Sie in einer Notiz erwähnt/ }).first();
    await expect(item).toContainText(`#${number} ${subject}`);
    await item.click();
    await expect(kimPage).toHaveURL(new RegExp(`/tickets/${number}$`));
    await kim.close();
  });
});

test.describe("Anwesenheit im Ticket", () => {
  test("zeigt, wer das Ticket ansieht und wer gerade eine Antwort schreibt (zwei Browser)", async ({ browser, page }) => {
    test.setTimeout(75_000);
    await login(page, "admin");
    const number = await createTicket(page, { customer: "Nordwind Logistik AG", subject: `E2E Anwesenheit ${Date.now()}`, description: "Zwei Bearbeiter." });

    const kim = await browser.newContext({ baseURL: test.info().project.use.baseURL, locale: "de-DE", timezoneId: "Europe/Berlin", viewport: { width: 1440, height: 900 } });
    const kimPage = await kim.newPage();
    await login(kimPage, "agent");
    await kimPage.goto(`/tickets/${number}`);
    const kimBar = kimPage.getByTestId("presence-bar");
    await expect(kimBar).toContainText("Alex sieht sich das Ticket an", { timeout: 15_000 });
    await expect(page.getByTestId("presence-bar")).toContainText("Kim sieht sich das Ticket an", { timeout: 15_000 });

    await composer(page, "Öffentliche Antwort").pressSequentially("Ich übernehme");
    await expect(kimBar).toContainText("Alex schreibt eine Antwort", { timeout: 15_000 });

    // Kollisionserkennung: Kim beginnt zu schreiben, Alex sendet zuerst – Kim wird gefragt.
    await composer(kimPage, "Öffentliche Antwort").pressSequentially("Ich schaue es mir an");
    await page.getByRole("button", { name: "Antwort senden" }).click();
    await expect(page.getByText(/Antwort gespeichert/)).toBeVisible();
    await kimPage.getByRole("button", { name: "Antwort senden" }).click();
    const dialog = kimPage.getByRole("alertdialog");
    await expect(dialog).toContainText("Neue Antwort von Alex Demo seit Sie begonnen haben – trotzdem senden?");
    await dialog.getByRole("button", { name: "Abbrechen" }).click();
    await expect(kimPage.getByRole("article", { name: /Öffentliche Antwort von Alex Demo/ })).toBeVisible();
    await expect(composer(kimPage, "Öffentliche Antwort")).toContainText("Ich schaue es mir an");

    // Alex verlässt das Ticket: Kim sieht ihn nicht mehr.
    await page.goto("/tickets");
    await expect(kimBar).toHaveCount(0, { timeout: 15_000 });
    await kim.close();
  });
});

test.describe("Später senden", () => {
  test("Antwort für morgen 8:00 planen, im Verlauf „Geplant für …“, bearbeiten und abbrechen", async ({ page }) => {
    await login(page, "agent");
    const number = await createTicket(page, { customer: "Nordwind Logistik AG", subject: `E2E Später ${Date.now()}`, description: "Antwort morgen früh." });
    await composer(page, "Öffentliche Antwort").fill("Guten Morgen, die Lösung folgt hier.");
    await page.getByRole("button", { name: "Senden und Status setzen" }).click();
    await page.getByRole("menuitem", { name: /Morgen, 8:00/ }).click();
    await expect(page.getByText(/Antwort geplant für/)).toBeVisible();
    const card = page.locator('[data-scheduled="SCHEDULED"]');
    await expect(card).toContainText("Geplant für");
    await expect(card).toContainText("Guten Morgen, die Lösung folgt hier.");
    await expect(card).toContainText("Für den Kunden noch nicht sichtbar");
    // Noch keine Nachricht im Ticket: keine erste Reaktion, keine E-Mail.
    const ticket = (await (await page.request.get(`/api/v1/tickets/${number}`)).json()) as { firstRespondedAt: string | null };
    expect(ticket.firstRespondedAt).toBeNull();

    // Bearbeiten: zurück in den Editor, neu planen über „Zeitpunkt wählen …“.
    await card.getByRole("button", { name: "Bearbeiten" }).click();
    await expect(card).toHaveCount(0);
    await expect(composer(page, "Öffentliche Antwort")).toContainText("Guten Morgen, die Lösung folgt hier.");
    await page.getByRole("button", { name: "Senden und Status setzen" }).click();
    await page.getByRole("menuitem", { name: "Zeitpunkt wählen …" }).click();
    const dialog = page.getByRole("dialog", { name: "Senden um …" });
    await dialog.getByLabel("Datum und Uhrzeit").fill(`${new Date().getFullYear() + 1}-01-05T09:30`);
    await dialog.getByRole("button", { name: "Senden planen" }).click();
    await expect(page.locator('[data-scheduled="SCHEDULED"]')).toContainText(/Geplant für Mo\., 05\.01\., 09:30|Geplant für .*05\.01\..*09:30/);

    await page.locator('[data-scheduled="SCHEDULED"]').getByRole("button", { name: "Abbrechen" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Antwort abbrechen" }).click();
    await expect(page.getByText("Geplante Antwort abgebrochen")).toBeVisible();
    await expect(page.locator("[data-scheduled]")).toHaveCount(0);
  });
});

test.describe("Smartphone", () => {
  test("„Mehr“ führt zu „Mein Profil“; Einstellungen ohne waagerechtes Scrollen", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await login(page, "agent");
    await page.goto("/tickets");
    await page.getByRole("navigation", { name: "Hauptnavigation" }).getByRole("button", { name: "Mehr" }).click();
    await page.getByRole("link", { name: "Mein Profil · Benachrichtigungen" }).click();
    await expect(page).toHaveURL(/\/profile$/);
    await expect(page.getByRole("region", { name: "Benachrichtigungen", exact: true })).toBeVisible();
    await expect(page.getByLabel("Kunde hat auf mein Ticket geantwortet: Push")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });
});
