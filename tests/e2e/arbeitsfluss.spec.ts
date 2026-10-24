import { expect, test, type Page } from "@playwright/test";
import { composer, login } from "./helpers";

/**
 * Arbeitsfluss der Berater: Arbeitsmodus „Abarbeiten“ (weiter nach dem Senden, Tasten J/K) und Kundensteckbrief mit
 * Keeper-Verweisen (Pflege auf der Kundenseite, Knopf im Ticket, Öffnen im Audit-Log).
 */

async function hansen(page: Page) {
  const list = (await (await page.request.get("/api/v1/organizations")).json()) as { items?: { id: string; name: string }[] } | { id: string; name: string }[];
  return (Array.isArray(list) ? list : list.items!).find((o) => o.name.startsWith("Hansen"))!;
}

test.describe("Arbeitsfluss", () => {
  test("Abarbeiten: Antwort senden führt zum nächsten Ticket; J/K blättern; Ende führt zur Liste", async ({ page }) => {
    await login(page, "admin");
    const org = await hansen(page);
    const stamp = Date.now();
    const me = ((await (await page.request.get("/api/v1/meta")).json()) as { me: { id: string } }).me.id;
    const created: number[] = [];
    // Mir zugewiesen: Die Standardansicht „Meine ungelösten Tickets“ zeigt sie.
    for (const n of [1, 2]) {
      const res = await page.request.post("/api/v1/tickets", { data: { subject: `Abarbeiten ${stamp} Nr ${n}`, descriptionHtml: "<p>Bitte prüfen.</p>", organizationId: org.id, assigneeId: me } });
      created.push(((await res.json()) as { number: number }).number);
    }
    await page.goto(`/tickets?q=${encodeURIComponent(`Abarbeiten ${stamp}`)}`);
    await expect(page.getByText(`Abarbeiten ${stamp} Nr 1`)).toBeVisible();
    await page.getByRole("button", { name: "Abarbeiten" }).click();
    await page.waitForURL(/\/tickets\/\d+$/);
    const bar = page.getByRole("region", { name: "Arbeitsmodus" });
    await expect(bar).toContainText("Ticket 1 von 2");
    const first = Number(new URL(page.url()).pathname.split("/").pop());
    expect(created).toContain(first);
    const second = created.find((n) => n !== first)!;

    // J: nächstes, K: zurück
    await page.locator("body").press("j");
    await page.waitForURL(new RegExp(`/tickets/${second}$`));
    await expect(bar).toContainText("Ticket 2 von 2");
    await page.locator("body").press("k");
    await page.waitForURL(new RegExp(`/tickets/${first}$`));

    // Antwort senden (ohne E-Mail) → automatisch weiter zum zweiten Ticket, das erste ist abgehakt.
    const editor = composer(page, "Öffentliche Antwort");
    await editor.click();
    await editor.pressSequentially("Erledigt.");
    const mailToggle = page.getByLabel("Per E-Mail senden");
    if (await mailToggle.isChecked().catch(() => false)) await mailToggle.uncheck();
    await page.getByRole("button", { name: /Antwort (dokumentieren|senden)/ }).first().click();
    await page.waitForURL(new RegExp(`/tickets/${second}$`));
    await expect(bar).toContainText("1 bearbeitet");

    // Weiter am Ende: zurück zur Liste, Arbeitsmodus beendet.
    await bar.getByRole("button", { name: "Weiter" }).click();
    await page.waitForURL(/\/tickets\?q=/);
    await expect(page.getByText(/Arbeitsmodus abgeschlossen/)).toBeVisible();
  });

  test("Keeper-Verweise: nur Keeper-Links, Knopf im Ticket, Öffnen wird protokolliert", async ({ page, context }) => {
    await login(page, "admin");
    const org = await hansen(page);
    const stamp = Date.now();
    await page.goto(`/customers/${org.id}`);
    const section = page.getByRole("region", { name: "Zugangsdaten (Keeper)" });
    await section.getByRole("button", { name: "Verweis auf Keeper" }).click();
    await section.getByLabel("Bezeichnung").fill(`SAP B1 Server ${stamp}`);
    await section.getByLabel("Link aus Keeper").fill("https://example.com/passwort");
    await expect(section.getByText("Nur Links zu Keeper")).toBeVisible();
    await expect(section.getByRole("button", { name: "Verweis anlegen" })).toBeDisabled();
    await section.getByLabel("Link aus Keeper").fill(`https://keepersecurity.eu/vault/#detail/E2E${stamp}`);
    await section.getByRole("button", { name: "Verweis anlegen" }).click();
    await expect(section.getByRole("link", { name: `SAP B1 Server ${stamp}` })).toBeVisible();

    const ticket = (await (await page.request.post("/api/v1/tickets", { data: { subject: `Keeper ${stamp}`, descriptionHtml: "<p>x</p>", organizationId: org.id } })).json()) as { number: number };
    await page.goto(`/tickets/${ticket.number}`);
    const button = page.getByRole("list", { name: "Zugangsdaten in Keeper" }).getByRole("link", { name: `SAP B1 Server ${stamp}` });
    await expect(button).toHaveAttribute("href", `https://keepersecurity.eu/vault/#detail/E2E${stamp}`);
    // Die Seite von Keeper ist im Test nicht erreichbar – der neue Tab wird abgefangen.
    await context.route("https://keepersecurity.eu/**", (route) => route.fulfill({ status: 200, body: "Keeper (Test)" }));
    const popup = context.waitForEvent("page");
    await button.click();
    await (await popup).close();
    await expect
      .poll(async () => {
        const audit = (await (await page.request.get("/api/v1/admin/audit?action=vault_link.open")).json()) as { items: { metadata: { label?: string; ticketNumber?: number } | null }[] };
        return audit.items.some((i) => i.metadata?.label === `SAP B1 Server ${stamp}` && i.metadata.ticketNumber === ticket.number);
      })
      .toBe(true);
  });
});
