import { expect, test } from "@playwright/test";
import { composer, createTicket, login, pick } from "./helpers";

test.describe("Tickets", () => {
  test.beforeEach(async ({ page }) => {
    await login(page, "admin");
  });

  test("Ticketliste zeigt Ansichten mit Zählern und filtert nach Suchtext", async ({ page }) => {
    await page.goto("/tickets");
    await expect(page.getByRole("heading", { name: "Meine ungelösten Tickets" })).toBeVisible();
    const views = page.getByRole("navigation", { name: "Ticketansichten" });
    await views.getByRole("button", { name: /Alle Tickets/ }).click();
    await expect(page.getByRole("heading", { name: "Alle Tickets" })).toBeVisible();
    await expect(page.getByRole("row").filter({ hasText: "B1if: Deadlock" })).toBeVisible();

    // Volltext: der Begriff steht nur in einer internen Notiz.
    await page.getByLabel("In dieser Ansicht suchen").fill("Preisabgleich");
    await expect(page.getByRole("row").filter({ hasText: "B1if: Deadlock" })).toBeVisible();
    await expect(page.locator("tbody tr")).toHaveCount(1);
  });

  test("Ticket anlegen, beantworten, intern notieren – Sichtbarkeit bleibt strikt getrennt", async ({ page }) => {
    const subject = `E2E Service Layer Timeout ${Date.now()}`;
    const number = await createTicket(page, { customer: "Nordwind Logistik AG", subject, description: "Der Service Layer antwortet nach 30 Sekunden mit einem Timeout." });

    // Neues Ticket erscheint als Tab und mit Standardvertrag des Kunden.
    await expect(page.getByRole("tab", { name: new RegExp(`#${number}`) })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Supportvertrag" })).toContainText("Supportvertrag Standard");
    await expect(page.getByRole("combobox", { name: "Status", exact: true })).toContainText("Neu");

    // Interne Notiz
    await page.getByRole("tab", { name: "Interne Notiz" }).click();
    await composer(page, "Interne Notiz").fill("Nur intern: nginx proxy_read_timeout prüfen.");
    await page.getByRole("button", { name: "Notiz speichern", exact: true }).click();
    const note = page.getByRole("article", { name: /Interne Notiz von Alex Demo/ });
    await expect(note).toContainText("nginx proxy_read_timeout");
    await expect(note.locator("xpath=..")).toHaveAttribute("data-visibility", "INTERNAL");
    // Eine Notiz ändert den Status nicht.
    await expect(page.getByRole("combobox", { name: "Status", exact: true })).toContainText("Neu");

    // Öffentliche Antwort mit „Senden als Wartet auf Kunde“
    await page.getByRole("tab", { name: "Öffentliche Antwort" }).click();
    await composer(page, "Öffentliche Antwort").fill("Bitte senden Sie uns das nginx-Fehlerprotokoll.");
    await page.getByRole("button", { name: "Senden und Status setzen" }).click();
    await page.getByRole("menuitem", { name: /als „Wartet auf Kunde“/ }).click();
    const reply = page.getByRole("article", { name: /Öffentliche Antwort von Alex Demo/ });
    await expect(reply).toContainText("nginx-Fehlerprotokoll");
    await expect(reply.locator("xpath=..")).toHaveAttribute("data-visibility", "PUBLIC");
    await expect(page.getByRole("combobox", { name: "Status", exact: true })).toContainText("Wartet auf Kunde");
    // Wer antwortet, übernimmt das Ticket.
    await expect(page.getByRole("combobox", { name: "Bearbeiter" })).toContainText("Alex Demo");

    // Die API liefert die Sichtbarkeit je Nachricht – genau eine interne.
    const timeline = (await (await page.request.get(`/api/v1/tickets/${number}/timeline`)).json()) as { comments: { visibility: string }[] };
    expect(timeline.comments.map((c) => c.visibility)).toEqual(["PUBLIC", "INTERNAL", "PUBLIC"]);
  });

  test("Eigenschaften ändern: Priorität, Tags, Wiedervorlage – mit Verlaufseinträgen", async ({ page }) => {
    const number = await createTicket(page, { customer: "Hansen Elektrotechnik GmbH", subject: `E2E Eigenschaften ${Date.now()}`, description: "Test der Eigenschaften." });

    await pick(page, "Priorität", "Dringend");
    await expect(page.getByRole("combobox", { name: "Priorität" })).toContainText("Dringend");

    await page.getByRole("combobox", { name: "Tags" }).click();
    await page.getByPlaceholder("Tag suchen oder anlegen …").fill("e2e-tag");
    await page.getByRole("option", { name: /„e2e-tag“ anlegen/ }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("combobox", { name: "Tags" })).toContainText("e2e-tag");

    await page.getByRole("button", { name: "Morgen 9 Uhr" }).click();
    await expect(page.getByLabel("Wiedervorlage am")).toBeVisible();

    await page.getByRole("button", { name: "Mir zuweisen" }).click();
    await expect(page.getByRole("combobox", { name: "Bearbeiter" })).toContainText("Alex Demo");
    // Zuweisung öffnet ein neues Ticket.
    await expect(page.getByRole("combobox", { name: "Status", exact: true })).toContainText("Offen");

    await page.getByLabel("Änderungen anzeigen").check();
    await expect(page.getByText(/Priorität: Normal → Dringend/)).toBeVisible();
    await expect(page.getByText(/Bearbeiter: – → Alex Demo/)).toBeVisible();

    // Geändertes Ticket taucht in der Ansicht „SLA“/Liste mit neuer Priorität auf.
    await page.goto(`/tickets?q=${number}`);
    await expect(page.getByRole("row").filter({ hasText: String(number) })).toContainText("Dringend");
  });

  test("Mehrere Tickets parallel in Tabs, Entwurf bleibt beim Tabwechsel erhalten", async ({ page }) => {
    const first = await createTicket(page, { customer: "Müller Maschinenbau GmbH", subject: `E2E Tab A ${Date.now()}`, description: "Erstes Ticket." });
    await composer(page, "Öffentliche Antwort").fill("Unfertiger Entwurf");
    const second = await createTicket(page, { customer: "Müller Maschinenbau GmbH", subject: `E2E Tab B ${Date.now()}`, description: "Zweites Ticket." });

    await expect(page.getByRole("tab", { name: new RegExp(`#${first}`) })).toBeVisible();
    await expect(page.getByRole("tab", { name: new RegExp(`#${second}`) })).toHaveAttribute("aria-selected", "true");

    await page.getByRole("tab", { name: new RegExp(`#${first}`) }).click();
    await expect(page).toHaveURL(new RegExp(`/tickets/${first}$`));
    await expect(composer(page, "Öffentliche Antwort")).toContainText("Unfertiger Entwurf");

    // Tab schließen führt zum Nachbar-Tab.
    await page.getByRole("button", { name: `Tab #${first} schließen` }).click();
    await expect(page).toHaveURL(new RegExp(`/tickets/${second}$`));
    await expect(page.getByRole("tab", { name: new RegExp(`#${first}`) })).toHaveCount(0);
  });

  test("Globale Suche (Strg+K) findet Tickets über Inhalte und springt zum Ticket", async ({ page }) => {
    await page.goto("/tickets");
    await page.keyboard.press("Control+k");
    await page.getByPlaceholder("Ticketnummer, Betreff, Fehlertext, Kunde …").fill("UNH-Segment");
    const hit = page.getByRole("option").filter({ hasText: "DESADV wird vom Großhandel" });
    await expect(hit).toBeVisible();
    await hit.click();
    await expect(page.getByRole("heading", { name: /DESADV wird vom Großhandel/ })).toBeVisible();
  });

  test("Massenaktion und gespeicherte Ansicht", async ({ page }) => {
    const stamp = Date.now();
    await createTicket(page, { customer: "Bäckerei Schmitt & Söhne KG", subject: `E2E Masse ${stamp} A`, description: "A" });
    await createTicket(page, { customer: "Bäckerei Schmitt & Söhne KG", subject: `E2E Masse ${stamp} B`, description: "B" });

    await page.goto(`/tickets?q=${encodeURIComponent(`E2E Masse ${stamp}`)}`);
    const views = page.getByRole("navigation", { name: "Ticketansichten" });
    await views.getByRole("button", { name: /Alle Tickets/ }).click();
    // Erst nach dem Wechsel der Ansicht suchen – der Wechsel setzt das Suchfeld zurück.
    await expect(page.getByRole("heading", { name: "Alle Tickets" })).toBeVisible();
    await page.getByLabel("In dieser Ansicht suchen").fill(`E2E Masse ${stamp}`);
    await expect(page.locator("tbody tr")).toHaveCount(2);

    await page.getByLabel("Alle Tickets dieser Seite auswählen").check();
    const toolbar = page.getByRole("toolbar", { name: "Massenaktionen" });
    await expect(toolbar).toContainText("2 Tickets ausgewählt");
    await toolbar.getByRole("combobox", { name: "Priorität für Auswahl setzen" }).click();
    await page.getByRole("option", { name: "Hoch" }).click();
    await expect(page.getByText("2 Tickets geändert")).toBeVisible();
    await expect(page.locator("tbody tr").filter({ hasText: "Hoch" })).toHaveCount(2);

    // Aktuellen Filter als persönliche Ansicht speichern.
    await page.getByRole("button", { name: "Als Ansicht speichern" }).click();
    await page.getByLabel("Name").fill(`Masse ${stamp}`);
    await page.getByRole("button", { name: "Ansicht speichern" }).click();
    await expect(views.getByRole("button", { name: new RegExp(`^Masse ${stamp}`) })).toContainText("2");

    // Eigene Ansicht umbenennen und – nach Rückfrage – wieder löschen.
    await views.getByRole("button", { name: `Ansicht Masse ${stamp} umbenennen` }).click();
    await page.getByRole("dialog", { name: "Ansicht umbenennen" }).getByLabel("Name").fill(`Sammel ${stamp}`);
    await page.getByRole("button", { name: "Umbenennen" }).click();
    await expect(views.getByRole("button", { name: new RegExp(`^Sammel ${stamp}`) })).toBeVisible();

    await views.getByRole("button", { name: `Ansicht Sammel ${stamp} löschen` }).click();
    const ask = page.getByRole("alertdialog");
    await expect(ask).toBeVisible();
    await ask.getByRole("button", { name: "Abbrechen" }).click();
    await expect(views.getByRole("button", { name: new RegExp(`^Sammel ${stamp}`) })).toBeVisible(); // Abbrechen löscht nichts
    await views.getByRole("button", { name: `Ansicht Sammel ${stamp} löschen` }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: /löschen/i }).click();
    await expect(views.getByRole("button", { name: new RegExp(`^Sammel ${stamp}`) })).toHaveCount(0);
  });

  test("Schließen ist endgültig und geschieht nur nach Rückfrage", async ({ page }) => {
    const number = await createTicket(page, { customer: "Hansen Elektrotechnik GmbH", subject: `E2E Schließen ${Date.now()}`, description: "Wird geschlossen." });
    const status = page.getByRole("combobox", { name: "Status", exact: true });

    await status.click();
    await page.getByRole("option", { name: "Geschlossen" }).click();
    const ask = page.getByRole("alertdialog", { name: "Ticket endgültig schließen?" });
    await expect(ask).toBeVisible();
    await ask.getByRole("button", { name: "Abbrechen" }).click();
    await expect(status).not.toContainText("Geschlossen");

    await status.click();
    await page.getByRole("option", { name: "Geschlossen" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Ticket schließen" }).click();
    await expect(status).toContainText("Geschlossen");
    await expect(status).toBeDisabled();
    // Geschlossene Tickets nehmen keine öffentliche Antwort mehr an; interne Notizen bleiben möglich.
    await expect(page.getByRole("tab", { name: "Öffentliche Antwort" })).toBeDisabled();
    const res = await page.request.patch(`/api/v1/tickets/${number}`, { data: { status: "OPEN" } });
    expect(res.status()).toBe(409);
  });

  test("Zusammenführen verschiebt den Verlauf und schließt das Quellticket", async ({ page }) => {
    const stamp = Date.now();
    const target = await createTicket(page, { customer: "Alpenblick Pharma Vertrieb GmbH", subject: `E2E Ziel ${stamp}`, description: "Zielticket." });
    const source = await createTicket(page, { customer: "Alpenblick Pharma Vertrieb GmbH", subject: `E2E Dublette ${stamp}`, description: "Text der Dublette." });

    await page.getByRole("button", { name: "Weitere Aktionen" }).click();
    await page.getByRole("menuitem", { name: "In anderes Ticket zusammenführen" }).click();
    await page.getByLabel("Ticket", { exact: true }).fill(`E2E Ziel ${stamp}`);
    await page.getByRole("option").filter({ hasText: `E2E Ziel ${stamp}` }).click();
    await page.getByRole("button", { name: `In #${target} zusammenführen` }).click();

    await expect(page).toHaveURL(new RegExp(`/tickets/${target}$`));
    await expect(page.getByText("Text der Dublette.")).toBeVisible();
    await expect(page.getByText(new RegExp(`Ticket #${source} .* wurde in dieses Ticket zusammengeführt`))).toBeVisible();

    await page.goto(`/tickets/${source}`);
    await expect(page.getByText(/Dieses Ticket wurde in/).first()).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Status", exact: true })).toContainText("Geschlossen");
    await expect(page.getByRole("tab", { name: "Öffentliche Antwort" })).toBeDisabled();
  });

  test("Tastaturkürzel und Dunkelmodus", async ({ page }) => {
    await page.goto("/tickets");
    await expect(page.getByRole("heading", { name: "Meine ungelösten Tickets" })).toBeVisible();
    await page.keyboard.press("?");
    await expect(page.getByRole("dialog", { name: "Tastaturkürzel" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.keyboard.press("n");
    await expect(page).toHaveURL(/\/tickets\/new$/);
    await page.keyboard.press("g");
    await page.keyboard.press("k");
    await expect(page).toHaveURL(/\/customers$/);

    await page.getByRole("button", { name: /Benutzermenü/ }).click();
    await page.getByRole("menuitemradio", { name: "Dunkel" }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
  });
});
