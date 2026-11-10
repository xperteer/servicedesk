import { expect, test, type Page } from "@playwright/test";
import { login } from "./helpers";
import { mail } from "./support/mail";

/**
 * Auswertung, Zufriedenheitsumfrage und Kontingent-Anzeige (docs/AUSWERTUNG.md). Die Demo-Daten enthalten einen Verlauf
 * der letzten 90 Tage (prisma/seed-demo-history.ts) mit Tickets, Zeiten und Bewertungen.
 */

const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test.describe("Auswertung", () => {
  test("zeigt Kennzahlen, Diagramme und Tabellen – mit Zeitraum, Filtern und Drill-down", async ({ page }) => {
    await login(page, "admin");
    await page.goto("/tickets");
    await page.getByRole("navigation", { name: "Hauptnavigation" }).getByRole("link", { name: "Auswertung" }).click();
    await expect(page).toHaveURL(/\/reports/);
    await expect(page.getByRole("heading", { name: "Auswertung" })).toBeVisible();

    const created = page.locator("[data-kpi=created]");
    await expect(created).toContainText("Neue Tickets");
    const total30 = Number((await created.locator("span").nth(1).innerText()).replace(/\D/g, ""));
    expect(total30).toBeGreaterThan(10);
    for (const kpi of ["solved", "open", "first-response", "resolution", "sla", "reopen", "csat", "effort"]) await expect(page.locator(`[data-kpi=${kpi}]`)).toBeVisible();
    await expect(page.getByRole("region", { name: "Eingang und Lösungen" }).locator("svg.recharts-surface")).toBeVisible();
    await expect(page.getByRole("region", { name: "Offener Bestand" }).locator("svg.recharts-surface")).toBeVisible();
    await expect(page.getByRole("table", { name: /Eingang nach Wochentag und Uhrzeit/ })).toBeVisible();
    await expect(page.getByRole("region", { name: "Kontingente" }).locator("[data-quota]").first()).toBeVisible();
    await expect(page.getByRole("region", { name: "Zufriedenheit" })).toContainText("Zufrieden");

    // Zeitraum 90 Tage: mindestens so viele Tickets wie in 30 Tagen; die Adresse merkt sich die Auswahl.
    await page.getByRole("radio", { name: "90 Tage" }).click();
    await expect(page).toHaveURL(/period=90d/);
    await expect(async () => {
      const total90 = Number((await created.locator("span").nth(1).innerText()).replace(/\D/g, ""));
      expect(total90).toBeGreaterThan(total30);
    }).toPass();

    // Filter Kunde: Top-Kunden zeigt nur noch diesen Kunden.
    await page.getByRole("combobox", { name: "Filter Kunde" }).click();
    await page.getByRole("option", { name: "Müller Maschinenbau GmbH" }).click();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/organizationId=/);
    const customers = page.getByRole("region", { name: "Top-Kunden" });
    await expect(customers.getByRole("row")).toHaveCount(2);
    await expect(customers).toContainText("Müller Maschinenbau GmbH");

    // CSV-Export: Link mit denselben Filtern.
    const csv = await customers.locator("a[data-csv=customers]").getAttribute("href");
    expect(csv).toMatch(/\/api\/v1\/reports\/export\?period=90d&organizationId=[^&]+&table=customers/);
    const file = await page.request.get(csv!);
    expect(file.headers()["content-type"]).toBe("text/csv; charset=utf-8");
    expect(await file.text()).toContain("Müller Maschinenbau GmbH");

    // Drill-down: „Neue Tickets“ öffnet die Ticketliste mit Zeitraum und Kunde.
    await created.click();
    await expect(page).toHaveURL(/\/tickets\?createdFrom=.*organizationId=/);
    await expect(page.locator("[data-filter-chip=created]")).toContainText("Angelegt");
    await expect(page.getByRole("combobox", { name: "Filter Kunde" })).toContainText("Müller Maschinenbau GmbH");
  });

  test("auf dem Smartphone über „Mehr“ erreichbar – Karten untereinander, ohne waagerechtes Scrollen", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await login(page, "agent");
    await page.goto("/tickets");
    await page.locator("nav[data-mobile-nav]").getByRole("button", { name: "Mehr" }).click();
    await page.getByRole("dialog", { name: "Mehr" }).getByRole("link", { name: "Auswertung" }).click();
    await expect(page.locator("[data-kpi=created]")).toBeVisible();
    await expect(page.getByRole("region", { name: "Eingang und Lösungen" }).locator("svg.recharts-surface")).toBeVisible();
    expect(await noOverflow(page)).toBe(true);
    // Kennzahlen zweispaltig
    const a = await page.locator("[data-kpi=created]").boundingBox();
    const b = await page.locator("[data-kpi=solved]").boundingBox();
    expect(Math.abs(a!.y - b!.y)).toBeLessThan(2);
    expect(a!.width).toBeLessThan(200);
  });

  test("Kontingent auf der Kundenseite: verbraucht, verbleibend und Zustand", async ({ page }) => {
    await login(page, "admin");
    await page.goto("/customers");
    await page.getByRole("link", { name: /Alpenblick Pharma/ }).first().click();
    const bar = page.locator("[data-quota-bar]").first();
    await expect(bar).toBeVisible();
    await expect(bar).toContainText("Kontingent");
    await expect(bar).toContainText(/verbleibend|über dem Kontingent/);
    await expect(bar.getByRole("progressbar", { name: "Verbrauch des Supportkontingents" })).toHaveAttribute("aria-valuetext", /% verbraucht/);
  });
});

test.describe.serial("Zufriedenheitsumfrage", () => {
  test.afterAll(async ({ browser }) => {
    // Für die übrigen Tests wieder ausschalten (sonst erhielten sie beim Lösen Umfragen).
    const page = await browser.newPage();
    await login(page, "admin");
    await page.request.patch("/api/v1/admin/survey", { data: { enabled: false } });
    await page.close();
  });

  test("Lösen → E-Mail mit Links; Aufruf speichert nichts, „Bewertung senden“ schon", async ({ page, browser }) => {
    await login(page, "admin");
    expect((await page.request.patch("/api/v1/admin/survey", { data: { enabled: true } })).ok()).toBe(true);

    // Ticket mit Ansprechpartner, öffentlicher Antwort und „Gelöst“
    const list = (await (await page.request.get("/api/v1/organizations")).json()) as { items?: { id: string; name: string }[] } | { id: string; name: string }[];
    const org = (Array.isArray(list) ? list : list.items!).find((o) => o.name.startsWith("Hansen"))!;
    // Eigener Ansprechpartner: Die Demo-Daten haben den übrigen kürzlich Umfragen geschickt (höchstens eine in 14 Tagen).
    const stamp = Date.now();
    const contact = (await (await page.request.post(`/api/v1/organizations/${org.id}/contacts`, { data: { firstName: "Uwe", lastName: `Umfrage${stamp}`, email: `umfrage${stamp}@hansen-elektro.example` } })).json()) as { id: string };
    const subject = `Umfrage-Test ${stamp}`;
    const ticket = (await (await page.request.post("/api/v1/tickets", { data: { subject, descriptionHtml: "<p>Etiketten drucken nicht.</p>", organizationId: org.id, contactId: contact.id } })).json()) as { id: string; number: number };
    expect((await page.request.post(`/api/v1/tickets/${ticket.id}/comments`, { data: { kind: "PUBLIC_REPLY", bodyHtml: "<p>Behoben.</p>" } })).ok()).toBe(true);
    expect((await page.request.patch(`/api/v1/tickets/${ticket.id}`, { data: { status: "SOLVED" } })).ok()).toBe(true);

    let link = "";
    await expect(async () => {
      await mail.flushOutbound();
      const sent = (await mail.sent()).find((m) => m.subject.startsWith(`Wie zufrieden waren Sie? – ${subject}`));
      expect(sent).toBeTruthy();
      link = /href="([^"]+bewertung=unzufrieden)"/.exec(sent!.bodyHtml)![1]!.replace(/&amp;/g, "&");
    }).toPass({ timeout: 20_000 });
    expect(link).toMatch(/^http:\/\/portal\.localhost:\d+\/umfrage\/[a-z0-9]+\.[0-9a-z]+\.[A-Za-z0-9_-]{43}\?bewertung=unzufrieden$/);

    // Im Verlauf: „Zufriedenheitsumfrage gesendet“
    await page.goto(`/tickets/${ticket.number}`);
    await expect(page.locator("[data-delivery=survey]")).toContainText("Zufriedenheitsumfrage gesendet");

    // Öffentliche Seite auf dem Smartphone (ohne Anmeldung): vorbelegt, aber nicht gespeichert.
    const customer = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "de-DE" });
    const survey = await customer.newPage();
    await survey.goto(link);
    await expect(survey.getByRole("heading", { name: "Wie war unser Support?" })).toBeVisible();
    await expect(survey.getByText(subject)).toBeVisible();
    await expect(survey.getByRole("radio", { name: /Unzufrieden/ })).toBeChecked();
    await survey.reload();
    expect(await noOverflow(survey)).toBe(true);
    let state = (await (await page.request.get(`/api/v1/tickets/${ticket.number}`)).json()) as { survey: { rating: string | null } };
    expect(state.survey.rating).toBeNull();

    // Auswahl ändern, Kommentar, senden
    await survey.getByText("Neutral", { exact: true }).click();
    await survey.getByRole("textbox").fill("Ging, hat aber etwas gedauert.");
    await survey.getByRole("button", { name: "Bewertung senden" }).click();
    await expect(survey.getByText("Vielen Dank für Ihre Bewertung!")).toBeVisible();
    await expect(survey.getByText(/Sie haben angegeben: 😐 Neutral/)).toBeVisible();
    await expect(survey.getByRole("button", { name: "Bewertung ändern" })).toBeVisible();
    state = (await (await page.request.get(`/api/v1/tickets/${ticket.number}`)).json()) as { survey: { rating: string | null } };
    expect(state.survey).toMatchObject({ rating: "NEUTRAL", feedback: "Ging, hat aber etwas gedauert." });

    // Ein veränderter Link führt ins Leere.
    await survey.goto(link.replace(/\.[A-Za-z0-9_-]{43}\?/, `.${"A".repeat(43)}?`));
    await expect(survey.getByText("Dieser Link ist nicht gültig.")).toBeVisible();
    await customer.close();

    // Im Ticket (intern): Bewertung und Kommentar
    await page.reload();
    await expect(page.locator("[data-testid=\"ticket-survey\"]")).toContainText("Neutral");
    await expect(page.locator("[data-testid=\"ticket-survey\"]")).toContainText("Ging, hat aber etwas gedauert.");
  });
});
