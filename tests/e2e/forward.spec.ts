import { expect, test } from "@playwright/test";
import { createTicket, login } from "./helpers";
import { mail } from "./support/mail";

/**
 * Weiterleitung an Dritte (z. B. Hersteller-Support) – gegen den Graph-Nachbau mit dem echten Worker.
 */
test.describe("Ticket weiterleiten", () => {
  test.beforeEach(async ({ page }) => {
    await mail.clear();
    await mail.flushOutbound();
    await login(page, "admin");
  });

  test("an ein gespeichertes Weiterleitungsziel: interner Eintrag „Weitergeleitet an …“, Versand, Antwort des Dritten", async ({ page }) => {
    const stamp = Date.now();
    const targetName = `SAP Support ${stamp}`;
    const targetAddress = `sap-support-${stamp}@partner.example`;

    // Weiterleitungsziel in der Verwaltung anlegen.
    await page.goto("/admin");
    await page.getByRole("tab", { name: "E-Mail", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Weiterleitungsziele" })).toBeVisible();
    await page.getByRole("button", { name: "Ziel anlegen" }).click();
    const dialog = page.getByRole("dialog", { name: "Weiterleitungsziel anlegen" });
    await dialog.getByLabel("Name").fill(targetName);
    await dialog.getByLabel("E-Mail-Adresse").fill(targetAddress);
    await dialog.getByRole("button", { name: "Ziel anlegen" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("cell", { name: targetName, exact: true })).toBeVisible();

    const subject = `E2E Weiterleitung ${stamp}`;
    const number = await createTicket(page, { customer: "Müller Maschinenbau GmbH", subject, description: "Beim Buchen erscheint Fehler 4711." });

    await page.getByRole("tab", { name: "Weiterleiten" }).click();
    const section = page.getByRole("region", { name: "Weiterleitung" });
    await expect(section).toContainText(`WG: ${subject} [SD-${number}]`);
    await expect(section).toContainText("Geht nicht an den Kunden");
    // Vorauswahl: die erste Nachricht des Tickets wird zitiert.
    await expect(section.getByRole("button", { name: "Zitierte Nachrichten wählen" })).toContainText("Zitiert:");

    // Der Kunde ist als Empfänger ausgeschlossen.
    const to = section.getByRole("combobox", { name: "An", exact: true });
    await to.fill("s.weber@mueller-maschinenbau.example");
    await to.press("Enter");
    await page.getByRole("button", { name: "Weiterleitung senden" }).click();
    await expect(page.getByText(/gehört zum Kunden dieses Tickets/)).toBeVisible();
    await section.getByRole("button", { name: "s.weber@mueller-maschinenbau.example aus „An“ entfernen" }).click();

    // Gespeichertes Ziel wählen, eigenen Text schreiben, Status „Wartet auf Dritte“.
    await section.getByRole("button", { name: targetName }).click();
    await expect(section.getByRole("button", { name: targetName })).toHaveAttribute("aria-pressed", "true");
    await expect(section).toContainText(targetAddress);
    await page.getByRole("textbox", { name: "Weiterleiten" }).fill("Bitte prüfen Sie Fehler 4711 in SAP Business One.");
    await page.getByLabel("Status auf „Wartet auf Dritte“ setzen").check();
    await page.getByRole("button", { name: "Weiterleitung senden" }).click();

    const entry = page.getByRole("article", { name: `Weitergeleitet an ${targetName}` });
    await expect(entry).toBeVisible();
    await expect(entry).toContainText("intern");
    await expect(entry).toContainText("Bitte prüfen Sie Fehler 4711");
    await expect(entry.locator("xpath=..")).toHaveAttribute("data-visibility", "INTERNAL");
    await expect(page.getByRole("combobox", { name: "Status", exact: true })).toContainText("Wartet auf Dritte");
    // Nach der Weiterleitung steht der Editor wieder auf der Antwort an den Kunden.
    await expect(page.getByRole("tab", { name: "Öffentliche Antwort" })).toHaveAttribute("aria-selected", "true");

    await mail.flushOutbound();
    await expect(entry.getByRole("status")).toContainText(`Gesendet an ${targetAddress}`, { timeout: 20_000 });
    const sent = (await mail.sent()).find((m) => m.subject === `WG: ${subject} [SD-${number}]`);
    expect(sent?.to).toEqual([targetAddress]);
    expect(sent?.cc).toEqual([]);
    expect(sent?.bodyHtml).toContain("Bitte prüfen Sie Fehler 4711 in SAP Business One.");
    expect(sent?.bodyHtml).toContain("Weitergeleitete Nachricht");
    expect(sent?.bodyHtml).toContain("Beim Buchen erscheint Fehler 4711.");

    // Der Dritte antwortet: interne Nachricht „Antwort von … (Weiterleitung)“, das Ticket ist wieder offen.
    await mail.deliver({ from: { address: targetAddress, name: "Partner Support" }, subject: `AW: ${sent!.subject}`, inReplyTo: sent!.internetMessageId, references: [sent!.internetMessageId], html: "<p>Bitte Hinweis 3304040 einspielen.</p>" });
    const answer = page.getByRole("article", { name: `Antwort von ${targetName} (Weiterleitung)` });
    await expect(async () => {
      await page.reload();
      await expect(answer).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 20_000 });
    await expect(answer).toContainText("Hinweis 3304040");
    await expect(answer).toContainText(`von ${targetAddress}`);
    await expect(page.getByRole("combobox", { name: "Status", exact: true })).toContainText("Offen");
    // Keine öffentliche Antwort, keine Kundennachricht entstanden.
    await expect(page.getByRole("article", { name: /Nachricht vom Kunden von/ }).filter({ hasText: "3304040" })).toHaveCount(0);

    // Aufräumen: Das Ziel steht den übrigen Tests nicht im Weg.
    const targets = (await (await page.request.get("/api/v1/admin/forward-targets")).json()) as { id: string; name: string }[];
    for (const t of targets.filter((x) => x.name === targetName)) await page.request.delete(`/api/v1/admin/forward-targets/${t.id}`);
  });
});
