import { expect, test } from "@playwright/test";
import { solidPng } from "../support/png";
import { composer, createTicket, login, pick } from "./helpers";

test.describe("Zeiterfassung und Abrechnung", () => {
  test("Timer starten, stoppen und buchen; manuell buchen; freigeben; exportieren", async ({ page }) => {
    await login(page, "admin");
    const subject = `E2E Zeit ${Date.now()}`;
    const number = await createTicket(page, { customer: "Nordwind Logistik AG", subject, description: "Zeiterfassung testen." });

    // Ein geöffnetes Ticket erzeugt keine Zeit: Timer steht auf 0 und läuft nicht.
    const timeSection = page.getByRole("region", { name: "Zeiterfassung" });
    await expect(timeSection.getByLabel("Timer", { exact: true })).toHaveText("00:00:00");

    await timeSection.getByRole("button", { name: "Timer starten" }).click();
    await expect(page.getByRole("link", { name: new RegExp(`Laufender Timer, Ticket ${number}`) })).toBeVisible();
    await expect(timeSection.getByLabel("Timer", { exact: true })).not.toHaveText("00:00:00");

    await timeSection.getByRole("button", { name: "Stoppen und buchen" }).click();
    const form = page.getByRole("form", { name: "Timer stoppen und buchen" });
    await expect(form.getByLabel("Dauer")).toHaveValue("1"); // gemessen, vom Mitarbeiter zu bestätigen
    await form.getByLabel("Dauer").fill("20");
    await form.getByLabel("Tätigkeit").fill("Analyse des Timeouts per Fernwartung");
    await form.getByRole("button", { name: "Stoppen und buchen" }).click();

    const entries = timeSection.getByRole("list", { name: "Zeitbuchungen" });
    // Supportvertrag Standard: 15-Minuten-Takt, aufrunden → 20 min werden zu 30 min, 125 €/h
    await expect(entries.getByRole("listitem").first()).toContainText("0:20 h");
    await expect(entries.getByRole("listitem").first()).toContainText("0:30 h");
    await expect(entries.getByRole("listitem").first()).toContainText("62,50");
    await expect(page.getByRole("link", { name: /Laufender Timer/ })).toHaveCount(0);

    // Manuelle Buchung
    await timeSection.getByRole("button", { name: "Zeit manuell buchen" }).click();
    const manual = page.getByRole("form", { name: "Zeit buchen" });
    await manual.getByLabel("Dauer").fill("1:10");
    await manual.getByLabel("Leistungsart").selectOption({ label: "Intern" });
    await manual.getByLabel("Tätigkeit").fill("Interne Abstimmung zum Vorgehen");
    await manual.getByRole("button", { name: "Zeit buchen" }).click();
    await expect(entries.getByRole("listitem")).toHaveCount(2);
    await expect(entries).toContainText("nicht abrechenbar");

    // Löschen nur nach Rückfrage: Abbrechen behält die Buchung, Bestätigen entfernt sie.
    await timeSection.getByRole("button", { name: "Zeit manuell buchen" }).click();
    const extra = page.getByRole("form", { name: "Zeit buchen" });
    await extra.getByLabel("Dauer").fill("0:15");
    await extra.getByLabel("Tätigkeit").fill("Versehentlich gebucht");
    await extra.getByRole("button", { name: "Zeit buchen" }).click();
    const mistaken = entries.getByRole("listitem").filter({ hasText: "Versehentlich gebucht" });
    await expect(mistaken).toBeVisible();
    await mistaken.getByRole("button", { name: "Buchung löschen" }).click();
    await page.getByRole("alertdialog", { name: "Zeitbuchung löschen?" }).getByRole("button", { name: "Abbrechen" }).click();
    await expect(mistaken).toBeVisible();
    await mistaken.getByRole("button", { name: "Buchung löschen" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Buchung löschen" }).click();
    await expect(mistaken).toHaveCount(0);
    await expect(entries.getByRole("listitem")).toHaveCount(2);

    // Freigabe der abrechenbaren Buchung im Ticket
    const billable = entries.getByRole("listitem").filter({ hasText: "Analyse des Timeouts" });
    await billable.getByRole("button", { name: "Buchung freigeben" }).click();
    await expect(billable).toContainText("Freigegeben");
    await expect(page.getByText("Abrechnung").first()).toBeVisible();

    // Übersicht und Export
    await page.goto("/time");
    await expect(page.getByRole("row").filter({ hasText: subject }).first()).toBeVisible();
    await page.getByRole("button", { name: "Abrechnungsexport" }).click();
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export erstellen" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^abrechnung-export-\d{4}\.csv$/);
    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    const csv = Buffer.concat(chunks).toString("utf8");
    expect(csv).toContain("Export-Nr;Buchungs-ID;Datum");
    expect(csv).toContain(subject);
    expect(csv).toContain(";20;30;0,5000;125,00;62,50;");
    expect(csv).not.toContain("Interne Abstimmung"); // nicht abrechenbar → nicht im Export

    await page.goto("/time");
    await expect(page.getByRole("row").filter({ hasText: "Analyse des Timeouts" })).toContainText("Exportiert");
    await page.getByRole("tab", { name: "Exporte" }).click();
    await expect(page.getByRole("link", { name: "CSV" }).first()).toBeVisible();

    // Exportierte Buchung ist gesperrt: kein Löschen/Freigeben mehr im Ticket.
    await page.goto(`/tickets/${number}`);
    const locked = page.getByRole("list", { name: "Zeitbuchungen" }).getByRole("listitem").filter({ hasText: "Analyse des Timeouts" });
    await expect(locked).toContainText("Exportiert");
    await expect(locked.getByRole("button")).toHaveCount(0);
  });
});

test.describe("Anhänge", () => {
  test("Datei an eine Antwort anhängen und wieder herunterladen", async ({ page }) => {
    await login(page, "agent");
    const number = await createTicket(page, { customer: "Müller Maschinenbau GmbH", subject: `E2E Anhang ${Date.now()}`, description: "Mit Anhang." });
    await page.locator('input[type="file"]').setInputFiles({ name: "b1if-message.log", mimeType: "text/plain", buffer: Buffer.from("2030-01-01 ERROR Deadlock victim\n") });
    await expect(page.getByText("b1if-message.log")).toBeVisible();
    await composer(page, "Öffentliche Antwort").fill("Log anbei.");
    await page.getByRole("button", { name: "Antwort senden", exact: true }).click();

    const link = page.getByRole("link", { name: /b1if-message\.log/ });
    await expect(link).toBeVisible();
    const href = await link.getAttribute("href");
    const res = await page.request.get(href!);
    expect(res.status()).toBe(200);
    expect(res.headers()["content-disposition"]).toContain("attachment");
    expect(res.headers()["x-content-type-options"]).toBe("nosniff");
    expect(await res.text()).toContain("Deadlock victim");
    expect(number).toBeGreaterThan(0);
  });
});

test.describe("Kunden", () => {
  test("Kunde mit Ansprechpartner und Vertrag anlegen, danach Ticket für den Kunden", async ({ page }) => {
    await login(page, "admin");
    const name = `E2E Kunde ${Date.now()} GmbH`;
    await page.goto("/customers");
    await page.getByRole("button", { name: "Neuer Kunde" }).click();
    const dialog = page.getByRole("dialog", { name: "Neuer Kunde" });
    await dialog.getByLabel("Name").fill(name);
    await dialog.getByLabel("Kundennummer").fill(`E2E-${Date.now()}`);
    await dialog.getByLabel("Systemlandschaft").fill("SAP Business One 10.0 auf HANA");
    await dialog.getByRole("button", { name: "Kunde anlegen" }).click();
    await expect(page.getByRole("heading", { name })).toBeVisible();

    await page.getByRole("button", { name: "Ansprechpartner", exact: true }).click();
    const contact = page.getByRole("dialog", { name: "Neuer Ansprechpartner" });
    await contact.getByLabel("Vorname").fill("Erika");
    await contact.getByLabel("Nachname").fill("Mustermann");
    await contact.getByLabel("E-Mail").fill("erika@e2e.example");
    await contact.getByLabel("Hauptansprechpartner").check();
    await contact.getByRole("button", { name: "Ansprechpartner anlegen" }).click();
    await expect(page.getByRole("cell", { name: "Erika Mustermann Hauptansprechpartner" })).toBeVisible();

    await page.getByRole("button", { name: "Vertrag", exact: true }).click();
    const contract = page.getByRole("dialog", { name: "Neuer Supportvertrag" });
    await contract.getByLabel("Bezeichnung").fill("E2E Wartung");
    await contract.getByLabel("Stundensatz (EUR)").fill("130,00");
    await contract.getByLabel("Enthaltene Stunden").fill("5");
    await contract.getByLabel("Periode").selectOption({ label: "pro Monat" });
    await contract.getByLabel("Standardvertrag für neue Tickets dieses Kunden").check();
    await contract.getByRole("button", { name: "Vertrag anlegen" }).click();
    await expect(page.getByText("E2E Wartung")).toBeVisible();
    await expect(page.getByText("5:00 h pro Monat")).toBeVisible();

    // Neues Ticket aus dem Kunden heraus: Kunde, Hauptansprechpartner und Standardvertrag sind vorbelegt.
    await page.getByRole("main").getByRole("link", { name: "Neues Ticket" }).click();
    await expect(page.getByRole("combobox", { name: "Kunde" })).toContainText(name);
    await expect(page.getByRole("combobox", { name: "Ansprechpartner" })).toContainText("Erika Mustermann");
    await expect(page.getByRole("combobox", { name: "Supportvertrag" })).toContainText("E2E Wartung (Standard)");
    await page.getByLabel("Betreff").fill("E2E Ticket für neuen Kunden");
    await page.getByRole("textbox", { name: "Beschreibung" }).fill("Erstes Anliegen.");
    await pick(page, "Priorität", "Hoch");
    await page.getByRole("button", { name: "Ticket anlegen" }).click();
    await page.waitForURL(/\/tickets\/\d+$/);
    await expect(page.getByRole("region", { name: "Kunde", exact: true })).toContainText("Erika Mustermann");
    await expect(page.getByRole("region", { name: "Systemlandschaft" })).toContainText("SAP Business One 10.0 auf HANA");
  });

  test("Kundenlogo: hochladen, in Kundenseite, Kundenliste und Ticketansicht sehen, entfernen", async ({ page }) => {
    await login(page, "agent");
    const name = "Hansen Elektrotechnik GmbH";
    await page.goto("/customers");
    await page.getByRole("link", { name }).click();
    await expect(page.getByRole("heading", { name })).toBeVisible();
    const panel = page.getByRole("region", { name: "Logo" });
    // Ohne Logo: Initialen. Die Suche läuft nur auf der Kunden-Domain – im Testnetz ist sie nicht auflösbar.
    await expect(panel.getByTestId("org-initials")).toHaveText("HG");
    await panel.getByRole("button", { name: "Logo neu suchen" }).click();
    await expect(page.getByText(/Kein Logo gefunden: hansen-elektro\.example ist nicht auflösbar/).first()).toBeVisible({ timeout: 15_000 });
    await expect(panel).toContainText("hansen-elektro.example ist nicht auflösbar");

    // Hochladen: SVG wird abgelehnt, ein PNG übernommen.
    await panel.getByTestId("logo-file").setInputFiles({ name: "logo.svg", mimeType: "image/svg+xml", buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') });
    await expect(page.getByText(/SVG und andere Formate werden nicht angenommen/)).toBeVisible();
    await panel.getByTestId("logo-file").setInputFiles({ name: "hansen.png", mimeType: "image/png", buffer: solidPng(120, 120, [230, 120, 20]) });
    const logo = panel.getByRole("img", { name: `Logo ${name}` });
    await expect(logo).toBeVisible();
    await expect(panel).toContainText("Hochgeladen am");
    await expect(page.getByRole("main").getByRole("img", { name: `Logo ${name}` })).toHaveCount(2); // Kopf und Logo-Bereich
    expect(await logo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(120);

    // Kundenliste und Ticketansicht zeigen dasselbe Logo.
    await page.goto("/customers");
    await expect(page.getByRole("row", { name: new RegExp(name) }).getByRole("img", { name: `Logo ${name}` })).toBeVisible();
    await createTicket(page, { customer: name, subject: `E2E Logo ${Date.now()}`, description: "Logo in der Ticketansicht." });
    const customer = page.getByRole("region", { name: "Kunde", exact: true });
    await expect(customer.getByRole("img", { name: `Logo ${name}` })).toBeVisible();
    expect(await customer.getByRole("img", { name: `Logo ${name}` }).evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(120);

    // Entfernen (mit Rückfrage): wieder Initialen, keine automatische Suche mehr.
    await customer.getByRole("link", { name }).click();
    await page.getByRole("region", { name: "Logo" }).getByRole("button", { name: "Logo entfernen" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Logo entfernen" }).click();
    await expect(page.getByRole("region", { name: "Logo" })).toContainText("Entfernt – es wird nicht automatisch gesucht.");
    await expect(page.getByRole("region", { name: "Logo" }).getByTestId("org-initials")).toBeVisible();
  });

  test("Agenten können keine Verträge anlegen", async ({ page }) => {
    await login(page, "agent");
    await page.goto("/customers");
    await page.getByRole("link", { name: "Nordwind Logistik AG" }).click();
    await expect(page.getByRole("heading", { name: "Nordwind Logistik AG" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Vertrag", exact: true })).toHaveCount(0);
    const org = new URL(page.url()).pathname.split("/").pop();
    const res = await page.request.post(`/api/v1/organizations/${org}/contracts`, { data: { name: "x", validFrom: "2030-01-01", hourlyRateCents: 1 } });
    expect(res.status()).toBe(403);
  });
});

test.describe("Verwaltung", () => {
  test("Benutzer anlegen, SLA-Richtlinien und Audit-Log einsehen", async ({ page }) => {
    await login(page, "admin");
    await page.goto("/admin");
    await page.getByRole("button", { name: "Benutzer anlegen" }).click();
    const dialog = page.getByRole("dialog", { name: "Benutzer anlegen" });
    const email = `neu-${Date.now()}@xperteer.example`;
    await dialog.getByLabel("E-Mail").fill(email);
    await dialog.getByLabel("Name").fill("Neue Kollegin");
    await dialog.getByRole("button", { name: "Benutzer anlegen" }).click();
    await expect(page.getByRole("row").filter({ hasText: email })).toContainText("Agent");

    await page.getByRole("tab", { name: "SLA-Richtlinien" }).click();
    await expect(page.getByText("Premium")).toBeVisible();
    await expect(page.getByText(/Mo, Di, Mi, Do, Fr 08:00–17:00 Uhr/).first()).toBeVisible();

    await page.getByRole("tab", { name: "Audit-Log" }).click();
    // Lesbare Einträge statt technischer Codes; der Code bleibt als Tooltip erhalten.
    const created = page.getByRole("row").filter({ hasText: "Benutzer angelegt" }).first();
    await expect(created).toContainText(`${email}; Agent`);
    await expect(created.getByTitle("user.create")).toBeVisible();
    await expect(page.getByRole("row").filter({ hasText: "Anmeldung" }).first()).toContainText("über die Entwicklungs-Anmeldung");
    await expect(page.getByRole("table")).not.toContainText("user.create");
  });
});

test.describe("Schmale Bildschirme", () => {
  test("Ticketansicht auf dem Smartphone: Betreff lesbar, rechte Spalte ausklappbar", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await login(page, "admin");
    const subject = `E2E Mobil ${Date.now()} mit einem bewusst langen Betreff für die schmale Kopfzeile`;
    await createTicket(page, { customer: "Nordwind Logistik AG", subject, description: "Mobile Ansicht." });

    // Der Betreff nutzt die volle Breite (zuvor blieb neben Nummer und Schaltflächen kaum Platz).
    const heading = page.getByRole("heading", { name: subject });
    const box = await heading.boundingBox();
    expect(box!.width).toBeGreaterThan(250);
    await expect(composer(page, "Öffentliche Antwort")).toBeVisible();

    // Rechte Spalte (Zeit und Kunde) lässt sich ein- und ausblenden und liegt unter der Kopfzeile.
    const context = page.getByRole("complementary", { name: "Zeiterfassung und Kunde" });
    await expect(context).toBeHidden();
    await page.getByRole("button", { name: "Zeit und Kunde ein- oder ausblenden" }).click();
    await expect(context).toBeVisible();
    const panel = await context.boundingBox();
    const head = await heading.boundingBox();
    expect(panel!.y).toBeGreaterThanOrEqual(head!.y + head!.height);
    await expect(context.getByRole("button", { name: "Timer starten" })).toBeVisible();
  });
});
