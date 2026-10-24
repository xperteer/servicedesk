import { expect, test, type Page } from "@playwright/test";
import { E2E } from "./support/config";
import { composer, createTicket, login } from "./helpers";

/**
 * Copilot im Antwort-Editor gegen den KI-Nachbau: „Entwurf mit KI“ mit Optionen, Entwurf mit Grundlage (Artikel/Ticket)
 * im Editor – gesendet wird nichts –, Rückfrage vor dem Ersetzen, Rückmeldung, „Umschreiben“ und der Weg über das
 * Panel „KI-Analyse“.
 */

type AiState = { origin: string; keys: { anthropicApiKey: string; azureApiKey: string }; requests: { kind: string; path: string; body: string }[] };
async function ai<T>(method: "GET" | "POST", path: string): Promise<T> {
  const res = await fetch(`${E2E.controlURL}/ai${path}`, { method });
  if (!res.ok) throw new Error(`Steuerung ${method} /ai${path}: ${res.status}`);
  return (await res.json()) as T;
}

async function enableAi(page: Page) {
  const state = await ai<AiState>("GET", "/state");
  const res = await page.request.patch("/api/v1/admin/ai", {
    data: {
      llmProvider: "ANTHROPIC",
      anthropicModelId: "claude-sonnet-5-5",
      anthropicApiKey: state.keys.anthropicApiKey,
      embeddingEndpoint: state.origin,
      embeddingDeployment: "text-embedding-3-small",
      embeddingApiVersion: "2024-10-21",
      embeddingApiKey: state.keys.azureApiKey,
      enabled: true,
      autoAnalysis: false,
      monthlyBudgetCents: null,
    },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
}

test.describe("Copilot", () => {
  test.beforeEach(async ({ page }) => {
    await ai("POST", "/reset");
    await login(page, "admin");
  });

  test.afterAll(async ({ browser }) => {
    const page = await browser.newPage();
    await login(page, "admin");
    await page.request.patch("/api/v1/admin/ai", { data: { enabled: false } });
    await page.close();
  });

  test("Entwurf mit KI: Optionen, Entwurf mit Grundlage im Editor, nichts gesendet; Ersetzen nach Rückfrage; Umschreiben", async ({ page }) => {
    await enableAi(page);
    const stamp = Date.now();
    const title = `Kassensystem${stamp} entsperren`;
    const article = await page.request.post("/api/v1/knowledge", { data: { title, bodyHtml: `<p>Wenn das Kassensystem${stamp} gesperrt ist: Benutzer in der Verwaltung entsperren.</p>`, status: "RELEASED", tags: [] } });
    expect(article.ok(), await article.text()).toBeTruthy();
    const number = await createTicket(page, { customer: "Nordwind Logistik AG", subject: `Kassensystem${stamp} gesperrt`, description: `Unser Benutzer ist im Kassensystem${stamp} gesperrt.` });

    const button = page.getByRole("button", { name: "Entwurf mit KI", exact: true }).first();
    await expect(button).toBeEnabled();
    await button.click();
    const options = page.getByRole("dialog", { name: "Optionen für den KI-Entwurf" });
    await expect(options).toBeVisible();
    await options.getByRole("radio", { name: "Freundlich" }).click();
    await options.getByLabel("Sprache").selectOption("DE");
    await options.getByLabel(/Anweisung/).fill("Lösung über Benutzer entsperren erklären");
    await options.getByRole("button", { name: "Entwurf erstellen" }).click();

    const editor = composer(page, "Öffentliche Antwort");
    await expect(editor).toContainText("Guten Tag,");
    await expect(editor).toContainText("Hinweis: Lösung über Benutzer entsperren erklären");
    const info = page.getByTestId("draft-info");
    await expect(info).toContainText("KI-Entwurf");
    // Grundlage: gelöste Tickets desselben Kunden bzw. freigegebene Artikel – mit Link (der Nachbau nennt die erste angebotene Quelle).
    const sources = info.getByTestId("draft-sources");
    await expect(sources).toContainText(/Grundlage: (Ticket #\d+|Artikel „)/);
    await expect(sources.getByRole("link").first()).toHaveAttribute("href", /\/(tickets|knowledge)\/\d+$/);
    await expect(info).toContainText("Ist die Version des Kunden bekannt?");
    await info.getByRole("button", { name: "Entwurf hilfreich" }).click();
    await expect(info.getByRole("button", { name: "Entwurf hilfreich" })).toHaveAttribute("aria-pressed", "true");
    // Nichts gesendet: keine öffentliche Antwort im Verlauf.
    await expect(page.getByRole("article", { name: /Öffentliche Antwort von Alex Demo/ })).toHaveCount(0);

    // Eigener Text im Editor: Ersetzen erst nach Rückfrage.
    await editor.click();
    await editor.press("Control+a");
    await editor.pressSequentially("Mein eigener Text.");
    await button.click();
    await options.getByRole("button", { name: "Entwurf erstellen" }).click();
    await expect(page.getByRole("alertdialog", { name: "Text im Editor durch den Entwurf ersetzen?" })).toBeVisible();
    await page.getByRole("button", { name: "Text ersetzen" }).click();
    await expect(editor).toContainText("Guten Tag,");
    await expect(editor).not.toContainText("Mein eigener Text.");

    // Umschreiben: markierten Text ins Englische.
    await editor.click();
    await editor.press("Control+a");
    await page.getByRole("button", { name: "Umschreiben", exact: true }).click();
    await page.getByRole("menuitem", { name: "Ins Englische" }).click();
    await expect(editor).toContainText("[EN]");
    await expect(page.getByText("Markierten Text umgeschrieben – bitte prüfen")).toBeVisible();

    // Kostenübersicht: eigene Zwecke.
    const calls = (await ai<AiState>("GET", "/state")).requests.filter((r) => r.kind === "anthropic");
    expect(calls.length).toBe(3);
    const analysis = await (await page.request.get(`/api/v1/tickets/${number}/copilot`)).json();
    expect(analysis).toMatchObject({ availability: { ok: true }, canUse: true });
  });

  test("aus dem Panel „KI-Analyse“; gesperrt mit Grund, wenn der Kunde ausgeschlossen ist", async ({ page }) => {
    await enableAi(page);
    const stamp = Date.now();
    const number = await createTicket(page, { customer: "Müller Maschinenbau GmbH", subject: `Copilot-Panel ${stamp}`, description: "Hello, our printer does not work since yesterday. Could you please check it?" });
    await page.getByTestId("ai-panel-copilot").click();
    const options = page.getByRole("dialog", { name: "Optionen für den KI-Entwurf" });
    await expect(options.getByLabel("Sprache")).toContainText("Automatisch (Englisch)");
    await options.getByRole("button", { name: "Entwurf erstellen" }).click();
    await expect(composer(page, "Öffentliche Antwort")).toContainText("Hello,");
    await expect(page.getByTestId("draft-info")).toContainText("Englisch, sachlich");

    // Kunde ausgeschlossen: Schaltfläche gesperrt, Grund als Hinweis – und kein Aufruf.
    const ticket = await (await page.request.get(`/api/v1/tickets/${number}`)).json();
    const res = await page.request.put(`/api/v1/organizations/${ticket.organization.id}/ai-policy`, { data: { aiProcessing: "DISABLED" } });
    expect(res.ok(), await res.text()).toBeTruthy();
    try {
      await ai("POST", "/reset");
      await page.reload();
      const button = page.getByRole("button", { name: "Entwurf mit KI", exact: true }).first();
      await expect(button).toBeDisabled();
      await expect(button).toHaveAttribute("title", /KI-Verarbeitung ausgeschaltet/);
      expect((await ai<AiState>("GET", "/state")).requests).toHaveLength(0);
    } finally {
      await page.request.put(`/api/v1/organizations/${ticket.organization.id}/ai-policy`, { data: { aiProcessing: "ALLOWED" } });
    }
  });
});
