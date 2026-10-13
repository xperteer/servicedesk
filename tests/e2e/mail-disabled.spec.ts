import { expect, test } from "@playwright/test";
import { composer, createTicket, login } from "./helpers";

/**
 * Projekt „ohne-e-mail“: dieselbe Anwendung ohne `MAIL_MAILBOX`. Sie verhält sich wie vor der E-Mail-Anbindung –
 * mit einem ruhigen Hinweis statt Bedienelementen, die nichts bewirken könnten.
 */
test.describe("E-Mail nicht eingerichtet", () => {
  test("Antworten werden nur dokumentiert: Hinweis statt Versandangaben, kein E-Mail-Eingang", async ({ page }) => {
    await login(page, "admin");
    const status = (await (await page.request.get("/api/v1/mail/status")).json()) as { enabled: boolean; mailbox: unknown; counts: { unassigned: number; failedInbound: number; failedOutbound: number } };
    expect(status.enabled).toBe(false);
    expect(status.mailbox).toBeNull();

    const subject = `E2E ohne E-Mail ${Date.now()}`;
    const number = await createTicket(page, { customer: "Müller Maschinenbau GmbH", subject, description: "Ohne E-Mail-Anbindung." });
    await expect(page.getByText("Die E-Mail-Anbindung ist nicht eingerichtet. Die Antwort wird im Ticket dokumentiert, aber nicht an den Kunden gesendet.")).toBeVisible();
    await expect(page.getByRole("region", { name: "E-Mail-Versand" })).toHaveCount(0);
    await expect(page.getByLabel("Per E-Mail senden")).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "An", exact: true })).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "E-Mail-CC" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Antwort senden", exact: true })).toHaveCount(0);

    await composer(page, "Öffentliche Antwort").fill("Antwort ohne E-Mail-Anbindung.");
    await page.getByRole("button", { name: "Antwort dokumentieren", exact: true }).click();
    const reply = page.getByRole("article", { name: /Öffentliche Antwort von/ }).filter({ hasText: "Antwort ohne E-Mail-Anbindung." });
    await expect(reply).toContainText("nur dokumentiert");
    await expect(reply.getByRole("status")).toHaveCount(0);

    // Die API lehnt einen Versandwunsch klar ab.
    const refused = await page.request.post(`/api/v1/tickets/${number}/comments`, { data: { kind: "PUBLIC_REPLY", bodyHtml: "<p>x</p>", email: { send: true, to: ["s.weber@mueller-maschinenbau.example"] } } });
    expect(refused.status()).toBe(409);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("mail_disabled");

    // Bei direktem Aufruf erklärt die Seite den Zustand.
    await page.goto("/mail");
    await expect(page.getByText("Die E-Mail-Anbindung ist nicht eingerichtet: Es werden keine E-Mails abgerufen oder gesendet.")).toBeVisible();
    // Kein Eintrag „E-Mail-Eingang“, solange dort nichts zu erledigen ist (dieses Projekt läuft vor den E-Mail-Tests).
    // Geprüft, nachdem der Zustand der Anbindung geladen ist (die Seite oben zeigt ihn bereits an).
    if (status.counts.unassigned + status.counts.failedInbound + status.counts.failedOutbound === 0) {
      await expect(page.getByRole("navigation", { name: "Hauptnavigation" }).getByRole("link", { name: /E-Mail-Eingang/ })).toHaveCount(0);
      await page.keyboard.press("?");
      const help = page.getByRole("dialog", { name: "Tastaturkürzel" });
      await expect(help).toContainText("Zu den Tickets");
      await expect(help).not.toContainText("E-Mail-Eingang");
      await page.keyboard.press("Escape");
    }
  });

  test("Verwaltung erklärt die fehlende Einrichtung – ohne Bedienelemente, die nichts bewirken", async ({ page }) => {
    await login(page, "admin");
    await page.goto("/admin");
    await page.getByRole("tab", { name: "E-Mail", exact: true }).click();
    await expect(page.getByRole("heading", { name: "E-Mail-Anbindung" })).toBeVisible();
    await expect(page.getByText("Die Anbindung an ein Support-Postfach in Microsoft 365 ist nicht eingerichtet.")).toBeVisible();
    await expect(page.getByText("docs/MAIL.md")).toBeVisible();
    await expect(page.getByRole("button", { name: "Verbindung testen" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Anbindung (pausieren|fortsetzen)/ })).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "Signatur" })).toHaveCount(0);
    // Antwortvorlagen sind unabhängig von der E-Mail-Anbindung nutzbar.
    await expect(page.getByRole("heading", { name: "Antwortvorlagen" })).toBeVisible();
    expect((await page.request.patch("/api/v1/admin/mail/settings", { data: { displayName: "x" } })).status()).toBe(409);
    const result = (await (await page.request.post("/api/v1/mail/test")).json()) as { ok: boolean; steps: { step: string; ok: boolean }[] };
    expect(result.ok).toBe(false);
    expect(result.steps).toHaveLength(1);
  });
});
