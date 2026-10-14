import { expect, test, type Page } from "@playwright/test";
import { composer, createTicket, login, ticketNumberBySubject } from "./helpers";
import { mail } from "./support/mail";

const openMailAdmin = async (page: Page) => {
  await page.goto("/admin");
  await page.getByRole("tab", { name: "E-Mail", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Postfach" })).toBeVisible();
};
const testResult = (page: Page) => page.getByRole("status", { name: "Ergebnis des Verbindungstests" });
const step = (page: Page, name: string) => testResult(page).locator(`li[data-step="${name}"]`);

test.describe("Verwaltung: E-Mail", () => {
  test.beforeEach(async ({ page }) => {
    await mail.clear();
    await mail.flushOutbound();
    await login(page, "admin");
  });

  test.afterEach(async ({ page }) => {
    // Auch nach einem Fehlschlag: Die Anbindung läuft für die übrigen Tests weiter, ohne Eingangsbestätigung.
    await mail.clear();
    await page.request.patch("/api/v1/admin/mail/settings", { data: { isActive: true, acknowledgementEnabled: false } });
  });

  test("Eingangsbestätigung: Text mit Platzhaltern, einschalten, im Ticket und in der gesendeten E-Mail", async ({ page }) => {
    const stamp = Date.now();
    await openMailAdmin(page);
    const panel = page.locator("section").filter({ has: page.getByRole("heading", { name: "Eingangsbestätigung", exact: true }) });
    await expect(panel).toContainText("Ausgeschaltet");
    // Noch kein Text gespeichert: Der Vorschlag steht im Editor.
    const editor = panel.getByRole("textbox", { name: "Text der Eingangsbestätigung" });
    await expect(editor).toContainText("vielen Dank für Ihre Nachricht");

    await editor.fill(`Danke ${stamp}, `);
    await panel.getByRole("button", { name: "+ Ansprechpartner" }).click();
    await editor.pressSequentially("! Ihre Nummer: ");
    await panel.getByRole("button", { name: "+ Ticketnummer" }).click();
    await expect(editor).toContainText(`Danke ${stamp}, {{contact.name}}! Ihre Nummer: {{ticket.number}}`);
    const preview = panel.getByRole("document", { name: "Vorschau der Eingangsbestätigung" });
    await expect(preview).toContainText(`Danke ${stamp}, Anna Albrecht! Ihre Nummer: SD-1042`);
    await expect(panel).toContainText("Betreff: AW: Lieferschein wird nicht gedruckt [SD-1042]");

    // Einschalten mit Rückfrage; der Text im Editor wird dabei gespeichert.
    await panel.getByRole("button", { name: "Einschalten" }).click();
    await page.getByRole("button", { name: "Eingangsbestätigung einschalten" }).click();
    await expect(page.getByText("Eingangsbestätigung eingeschaltet", { exact: true })).toBeVisible();
    await expect(panel).toContainText("Eingeschaltet");
    await expect(panel.getByRole("button", { name: "Text speichern" })).toBeDisabled();

    // Neue E-Mail eines bekannten Ansprechpartners → Ticket mit Eingangsbestätigung.
    const subject = `Bestätigung Eingang${stamp}`;
    await mail.deliver({ from: { address: "lars.nielsen@hansen-elektro.example", name: "Lars Nielsen" }, subject, text: "Der Export nach DATEV bricht ab." });
    await mail.flushOutbound();
    const number = await ticketNumberBySubject(page, `Eingang${stamp}`);
    await page.goto(`/tickets/${number}`);
    const ack = page.getByRole("article", { name: "Eingangsbestätigung" });
    await expect(ack).toContainText("automatisch per E-Mail");
    await expect(ack.getByRole("status")).toContainText("Gesendet an lars.nielsen@hansen-elektro.example", { timeout: 20_000 });
    await ack.getByRole("button", { name: "Text der Bestätigung" }).click();
    await expect(ack).toContainText(`Danke ${stamp}, Lars Nielsen! Ihre Nummer: SD-${number}`);
    // Keine Antwort eines Mitarbeiters: Das Ticket bleibt neu.
    await expect(page.getByRole("combobox", { name: "Status", exact: true })).toContainText("Neu");

    const sent = (await mail.sent()).find((m) => m.subject === `AW: ${subject} [SD-${number}]`);
    expect(sent, "gesendete Eingangsbestätigung").toBeTruthy();
    expect(sent!.to).toEqual(["lars.nielsen@hansen-elektro.example"]);
    expect(sent!.bodyHtml).toContain(`Danke ${stamp}, Lars Nielsen! Ihre Nummer: SD-${number}`);
    expect(sent!.bodyHtml).not.toContain("{{");
  });

  test("Zustand des Postfachs und Verbindungstest mit den Schritten von Microsoft Graph", async ({ page }) => {
    await mail.runJob("mail.sync");
    await openMailAdmin(page);
    await expect(page.getByText(mail.address, { exact: true })).toBeVisible();
    await expect(page.getByText("Aktiv", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Keiner – der letzte Abruf war fehlerfrei.")).toBeVisible();
    await expect(page.getByText(/ältere E-Mails des Postfachs werden nie übernommen/)).toBeVisible();

    // Alles in Ordnung.
    await page.getByRole("button", { name: "Verbindung testen" }).click();
    await expect(testResult(page)).toContainText("Verbindungstest bestanden");
    for (const name of ["Konfiguration", "Anmeldung", "Postfach", "Lesen", "Schreiben", "Senden"]) await expect(step(page, name)).toContainText("in Ordnung");
    await expect(step(page, "Postfach")).toContainText("Posteingang");

    // Sendeberechtigung nur in Exchange vergeben: am Token nicht ablesbar → „nicht prüfbar“, kein Fehlschlag.
    await mail.setState({ tokenRoles: [] });
    await page.getByRole("button", { name: "Verbindung testen" }).click();
    await expect(step(page, "Senden")).toContainText("nicht prüfbar");
    await expect(testResult(page)).toContainText("Verbindungstest bestanden");

    // Kein Zugriff auf das Postfach: Der Test nennt den Schritt und die Meldung, danach endet die Liste.
    await mail.setState({ forbidden: true });
    await page.getByRole("button", { name: "Verbindung testen" }).click();
    await expect(testResult(page)).toContainText("Verbindungstest fehlgeschlagen");
    await expect(step(page, "Postfach")).toContainText("fehlgeschlagen");
    await expect(step(page, "Postfach")).toContainText("403");
    await expect(step(page, "Senden")).toHaveCount(0);
  });

  test("Signatur mit Platzhaltern: Vorschau, Speichern, im Antwort-Editor und in der gesendeten E-Mail", async ({ page }) => {
    const stamp = Date.now();
    await openMailAdmin(page);
    const editor = page.getByRole("textbox", { name: "Signatur" });
    await editor.fill(`Freundliche Grüße ${stamp}`);
    await editor.press("Enter");
    await page.getByRole("button", { name: "+ Name" }).click();
    await editor.pressSequentially(" · ");
    await page.getByRole("button", { name: "+ E-Mail-Adresse" }).click();
    await expect(editor).toContainText("{{agent.name}} · {{agent.email}}");

    // Vorschau mit den Angaben des angemeldeten Benutzers – schon während der Eingabe.
    const preview = page.getByRole("document", { name: "Vorschau der Signatur" });
    await expect(preview).toContainText(`Freundliche Grüße ${stamp}`);
    await expect(preview).toContainText("Alex Demo · admin@demo.xperteer.local");
    await page.getByRole("button", { name: "Signatur speichern" }).click();
    // Genau die Meldung – die Beschreibung des Bereichs enthält dieselben Wörter („… ohne Signatur gespeichert.“).
    await expect(page.getByText("Signatur gespeichert", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Signatur speichern" })).toBeDisabled();

    // Im Ticket: Die Signatur wird angekündigt und lässt sich ansehen; die E-Mail trägt sie, die Antwort im Ticket nicht.
    const subject = `E2E Mail Signatur ${stamp}`;
    await createTicket(page, { customer: "Hansen Elektrotechnik GmbH", subject, description: "Signatur prüfen." });
    const section = page.getByRole("region", { name: "E-Mail-Versand" });
    await section.getByRole("button", { name: "Signatur wird angehängt" }).click();
    await expect(page.getByRole("region", { name: "Vorschau der Signatur" })).toContainText(`Freundliche Grüße ${stamp}`);
    await expect(page.getByRole("region", { name: "Vorschau der Signatur" })).toContainText("Alex Demo · admin@demo.xperteer.local");
    await composer(page, "Öffentliche Antwort").fill("Der Termin ist bestätigt.");
    await page.getByRole("button", { name: "Antwort senden", exact: true }).click();
    const reply = page.getByRole("article", { name: /Öffentliche Antwort von/ }).filter({ hasText: "Der Termin ist bestätigt." });
    await expect(reply).toBeVisible();
    await mail.flushOutbound();
    await expect(reply.getByRole("status")).toContainText("Gesendet an lars.nielsen@hansen-elektro.example", { timeout: 20_000 });
    await expect(reply).not.toContainText(`Freundliche Grüße ${stamp}`);
    const sent = (await mail.sent()).find((m) => m.subject.includes(subject));
    expect(sent!.bodyHtml).toContain("Der Termin ist bestätigt.");
    expect(sent!.bodyHtml).toContain(`Freundliche Grüße ${stamp}`);
    expect(sent!.bodyHtml).toContain("Alex Demo · admin@demo.xperteer.local");
    expect(sent!.bodyHtml).not.toContain("{{agent");
  });

  test("Antwortvorlagen: anlegen, im Editor einfügen, Reihenfolge, deaktivieren, löschen", async ({ page }) => {
    const stamp = Date.now();
    const first = `Rückfrage Protokolle ${stamp}`;
    const second = `Wartungsfenster ${stamp}`;
    await openMailAdmin(page);
    for (const [name, text] of [
      [first, "Bitte senden Sie uns das Protokoll des betroffenen Zeitraums."],
      [second, "Die Änderung spielen wir im nächsten Wartungsfenster ein."],
    ] as const) {
      await page.getByRole("button", { name: "Vorlage anlegen" }).click();
      const dialog = page.getByRole("dialog", { name: "Antwortvorlage anlegen" });
      await dialog.getByLabel("Name").fill(name);
      await dialog.getByRole("textbox", { name: "Text der Vorlage" }).fill(text);
      await dialog.getByRole("button", { name: "Vorlage anlegen" }).click();
      await expect(page.getByRole("row").filter({ hasText: name })).toContainText("Aktiv");
    }
    // Doppelter Name: Der Server lehnt ab, der Dialog zeigt die Meldung.
    await page.getByRole("button", { name: "Vorlage anlegen" }).click();
    const duplicate = page.getByRole("dialog", { name: "Antwortvorlage anlegen" });
    await duplicate.getByLabel("Name").fill(first);
    await duplicate.getByRole("textbox", { name: "Text der Vorlage" }).fill("Doppelt.");
    await duplicate.getByRole("button", { name: "Vorlage anlegen" }).click();
    await expect(duplicate.getByRole("alert")).toBeVisible();
    await duplicate.getByRole("button", { name: "Abbrechen" }).click();

    // Reihenfolge ändern: die zweite Vorlage nach oben.
    const rows = page.getByRole("row").filter({ hasText: String(stamp) });
    await expect(rows.nth(0)).toContainText(first);
    await page.getByRole("button", { name: `${second} nach oben` }).click();
    await expect(rows.nth(0)).toContainText(second);
    await expect(rows.nth(1)).toContainText(first);

    // Im Antwort-Editor: Menü „Vorlage“ in der eingestellten Reihenfolge; der Text landet an der Schreibmarke.
    await createTicket(page, { customer: "Hansen Elektrotechnik GmbH", subject: `E2E Mail Vorlage ${stamp}`, description: "Vorlage verwenden." });
    const editor = composer(page, "Öffentliche Antwort");
    await editor.fill("Guten Tag Herr Nielsen,");
    await page.getByRole("button", { name: "Vorlage", exact: true }).click();
    const items = page.getByRole("menuitem").filter({ hasText: String(stamp) });
    await expect(items).toHaveText([second, first]);
    await items.filter({ hasText: first }).click();
    await expect(editor).toContainText("Guten Tag Herr Nielsen,");
    await expect(editor).toContainText("Bitte senden Sie uns das Protokoll des betroffenen Zeitraums.");
    await expect(editor).toBeFocused();
    // Interne Notizen kennen keine Antwortvorlagen.
    await page.getByRole("tab", { name: "Interne Notiz" }).click();
    await expect(page.getByRole("button", { name: "Vorlage", exact: true })).toHaveCount(0);

    // Deaktivierte Vorlagen stehen im Editor nicht mehr zur Wahl; Löschen nur nach Rückfrage.
    await openMailAdmin(page);
    await page.getByRole("button", { name: `${first} deaktivieren` }).click();
    await expect(page.getByRole("row").filter({ hasText: first })).toContainText("Inaktiv");
    const active = (await (await page.request.get("/api/v1/reply-templates")).json()) as { name: string }[];
    expect(active.map((t) => t.name)).toContain(second);
    expect(active.map((t) => t.name)).not.toContain(first);

    await page.getByRole("button", { name: `${first} bearbeiten` }).click();
    const edit = page.getByRole("dialog", { name: "Antwortvorlage bearbeiten" });
    await edit.getByLabel("Name").fill(`${first} (alt)`);
    await edit.getByRole("button", { name: "Vorlage speichern" }).click();
    await expect(page.getByRole("row").filter({ hasText: `${first} (alt)` })).toBeVisible();

    await page.getByRole("button", { name: `${second} löschen` }).click();
    const ask = page.getByRole("alertdialog");
    await ask.getByRole("button", { name: "Abbrechen" }).click();
    await expect(page.getByRole("row").filter({ hasText: second })).toBeVisible();
    await page.getByRole("button", { name: `${second} löschen` }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Vorlage löschen" }).click();
    await expect(page.getByRole("row").filter({ hasText: second })).toHaveCount(0);
    await page.getByRole("button", { name: `${first} (alt) löschen` }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Vorlage löschen" }).click();
    await expect(page.getByRole("row").filter({ hasText: String(stamp) })).toHaveCount(0);
  });

  test("Anbindung pausieren und fortsetzen – mit Rückfrage; pausiert werden Antworten nur dokumentiert", async ({ page }) => {
    const stamp = Date.now();
    const number = await createTicket(page, { customer: "Hansen Elektrotechnik GmbH", subject: `E2E Mail Pause ${stamp}`, description: "Pausieren." });
    await openMailAdmin(page);

    await page.getByRole("button", { name: "Anbindung pausieren" }).click();
    const ask = page.getByRole("alertdialog", { name: "E-Mail-Anbindung pausieren?" });
    await ask.getByRole("button", { name: "Abbrechen" }).click();
    await expect(page.getByRole("button", { name: "Anbindung pausieren" })).toBeVisible();
    await page.getByRole("button", { name: "Anbindung pausieren" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Anbindung pausieren" }).click();
    await expect(page.getByText("Pausiert", { exact: true })).toBeVisible();
    await expect(page.getByText("Pausiert: Es wird nichts abgerufen und nichts gesendet.")).toBeVisible();

    // Im Ticket: kein Versandblock, ein ruhiger Hinweis, die Schaltfläche dokumentiert nur.
    await page.goto(`/tickets/${number}`);
    await expect(page.getByText("Die E-Mail-Anbindung ist pausiert. Die Antwort wird im Ticket dokumentiert, aber nicht an den Kunden gesendet.")).toBeVisible();
    await expect(page.getByRole("region", { name: "E-Mail-Versand" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Antwort dokumentieren", exact: true })).toBeVisible();
    const refused = await page.request.post(`/api/v1/tickets/${number}/comments`, { data: { kind: "PUBLIC_REPLY", bodyHtml: "<p>x</p>", email: { send: true, to: ["lars.nielsen@hansen-elektro.example"] } } });
    expect(refused.status()).toBe(409);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("mail_disabled");

    // Fortsetzen.
    await openMailAdmin(page);
    await page.getByRole("button", { name: "Anbindung fortsetzen" }).click();
    await page.getByRole("alertdialog", { name: "E-Mail-Anbindung fortsetzen?" }).getByRole("button", { name: "Anbindung fortsetzen" }).click();
    await expect(page.getByText("Aktiv", { exact: true }).first()).toBeVisible();
    await page.goto(`/tickets/${number}`);
    await expect(page.getByRole("region", { name: "E-Mail-Versand" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Antwort senden", exact: true })).toBeVisible();
  });
});
