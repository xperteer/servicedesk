import { expect, test, type Page } from "@playwright/test";
import { E2E } from "./support/config";
import { composer, createTicket, login } from "./helpers";

/** Steuerung des KI-Nachbaus im Hilfsprozess (`support/mail-stack.ts`). */
type AiState = { origin: string; keys: { anthropicApiKey: string; awsAccessKeyId: string; awsSecretAccessKey: string; azureApiKey: string }; requests: { kind: string; path: string; body: string }[] };
async function ai<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${E2E.controlURL}/ai${path}`, { method, headers: body === undefined ? undefined : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!res.ok) throw new Error(`Steuerung ${method} /ai${path}: ${res.status}`);
  return (await res.json()) as T;
}

/** Richtet die KI über die API ein (Anthropic gegen den Nachbau, Azure OpenAI) und schaltet sie ein. */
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
      autoAnalysis: true,
      monthlyBudgetCents: null,
    },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
}

const openAiAdmin = async (page: Page) => {
  await page.goto("/admin");
  await page.getByRole("tab", { name: "KI", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Sprachmodell", exact: true })).toBeVisible();
};

test.describe("KI", () => {
  test.beforeEach(async ({ page }) => {
    await ai("POST", "/reset");
    await login(page, "admin");
  });

  test.afterAll(async ({ browser }) => {
    // Für die übrigen Tests: KI wieder aus.
    const page = await browser.newPage();
    await login(page, "admin");
    await page.request.patch("/api/v1/admin/ai", { data: { enabled: false } });
    await page.close();
  });

  test("Verwaltung → KI: Anbieter einrichten, Verbindung testen, Preise, Einschalten, Kosten", async ({ page }) => {
    const state = await ai<AiState>("GET", "/state");
    await openAiAdmin(page);
    await expect(page.getByTestId("ai-enabled-state")).toHaveText("Ausgeschaltet");
    await expect(page.getByRole("button", { name: "KI einschalten" })).toBeDisabled();

    // Sprachmodell: Anthropic API (Modell vorbelegt), Schlüssel speichern.
    const llmPanel = page.locator("section").filter({ has: page.getByRole("heading", { name: "Sprachmodell", exact: true }) });
    await llmPanel.getByRole("radio", { name: /Anthropic API \(USA\)/ }).check();
    await expect(llmPanel.getByLabel("Modell", { exact: true })).toHaveValue("claude-sonnet-5-5");
    await llmPanel.getByLabel("API-Schlüssel", { exact: true }).fill(state.keys.anthropicApiKey);
    await page.getByRole("button", { name: "Sprachmodell speichern" }).click();
    await expect(page.getByText("Sprachmodell gespeichert")).toBeVisible();
    await expect(page.getByTestId("ai-anthropic-key-state")).toContainText(`endet auf „…${state.keys.anthropicApiKey.slice(-4)}“`);
    await llmPanel.getByRole("button", { name: "Verbindung testen" }).click();
    const llmResult = page.getByRole("status", { name: "Ergebnis des Verbindungstests (Sprachmodell)" });
    await expect(llmResult).toContainText("Verbindungstest bestanden");
    await expect(llmResult).toContainText("Das Modell hat geantwortet: „OK“");

    // Azure OpenAI
    const embPanel = page.locator("section").filter({ has: page.getByRole("heading", { name: "Azure OpenAI", exact: true }) });
    await embPanel.getByLabel("Endpunkt").fill(state.origin);
    await expect(embPanel.getByLabel("Embedding-Deployment")).toHaveValue("text-embedding-3-small");
    await embPanel.getByLabel("API-Schlüssel").fill(state.keys.azureApiKey);
    await embPanel.getByRole("button", { name: "Azure OpenAI speichern" }).click();
    await expect(page.getByText("Azure OpenAI gespeichert")).toBeVisible();
    await embPanel.getByRole("button", { name: "Embeddings testen" }).click();
    await expect(page.getByRole("status", { name: "Ergebnis des Verbindungstests (Azure OpenAI)" })).toContainText("1536 Dimensionen");

    // Preise je Modell
    await page.getByLabel("Eingabepreis claude-sonnet-5-5").fill("3,00");
    await page.getByLabel("Ausgabepreis claude-sonnet-5-5").fill("15,00");
    await page.getByLabel("Eingabepreis text-embedding-3-small").fill("0,02");
    await page.getByRole("button", { name: "Preise speichern" }).click();
    await expect(page.getByText("Preise gespeichert")).toBeVisible();

    // Einschalten (mit Rückfrage)
    await page.getByRole("button", { name: "KI einschalten" }).click();
    await page.getByRole("button", { name: "KI einschalten" }).last().click();
    await expect(page.getByTestId("ai-enabled-state")).toHaveText("Eingeschaltet");

    // Kostenübersicht: die beiden Verbindungstests
    await page.reload();
    await page.getByRole("tab", { name: "KI", exact: true }).click();
    const costs = page.getByTestId("ai-costs");
    await expect(costs.getByTestId("ai-total-Aufrufe")).toHaveText("2");
    await expect(costs.getByRole("table", { name: "Zweck" })).toContainText("Verbindungstest");

    // Schlüssel erscheinen nirgends.
    const html = await page.content();
    for (const key of [state.keys.anthropicApiKey, state.keys.azureApiKey]) expect(html).not.toContain(key);
    expect(await (await page.request.get("/api/v1/admin/ai")).text()).not.toContain(state.keys.anthropicApiKey);
    // Die Anfrage an den Nachbau kam tatsächlich über das SDK.
    expect((await ai<AiState>("GET", "/state")).requests.map((r) => r.kind).sort()).toEqual(["anthropic", "azure"]);
  });

  test("KI-Analyse: Vorschlag erscheint, Kategorie übernehmen, Rückfragen als Entwurf in die Antwort", async ({ page }) => {
    await enableAi(page);
    const stamp = Date.now();
    const number = await createTicket(page, { customer: "Nordwind Logistik AG", subject: `EDI-Import hängt ${stamp}`, description: "Die EDI-Nachrichten vom Lieferanten werden seit gestern nicht übernommen." });

    const panel = page.getByTestId("ai-panel");
    await expect(panel.getByRole("heading", { name: /KI-Analyse/ })).toBeVisible();
    await expect(panel.getByText("KI-Vorschlag", { exact: true })).toBeVisible();
    // Die Analyse läuft im Worker; das Panel lädt nach, bis sie fertig ist.
    await expect(panel.getByTestId("ai-summary")).toContainText(`EDI-Import hängt ${stamp}`, { timeout: 30_000 });
    await expect(page.getByRole("combobox", { name: "Kategorie", exact: true })).toContainText("Keine Kategorie");

    await panel.getByRole("button", { name: "Kategorie übernehmen" }).click();
    await expect(page.getByText("Kategorie übernommen")).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Kategorie", exact: true })).toContainText("EDI");
    await expect(panel.getByText("gesetzt").first()).toBeVisible();
    // Im Verlauf als Änderung des Mitarbeiters, mit Herkunft.
    await page.getByLabel("Änderungen anzeigen").check();
    await expect(page.getByText(/Kategorie: – → EDI; aus KI-Vorschlag übernommen/)).toBeVisible();

    // Rückfragen landen als Entwurf im Editor – gesendet wird nichts.
    await panel.getByRole("button", { name: "Rückfragen in Antwort übernehmen" }).click();
    await expect(composer(page, "Öffentliche Antwort")).toContainText("Seit wann tritt der Fehler auf");
    await expect(page.getByRole("article", { name: /Öffentliche Antwort von Alex Demo/ })).toHaveCount(0);

    // Rückmeldung
    await panel.getByRole("button", { name: "Hilfreich", exact: true }).click();
    await expect(panel.getByRole("button", { name: "Hilfreich", exact: true })).toHaveAttribute("aria-pressed", "true");

    // Erneut ausführen: neue Version
    await panel.getByRole("button", { name: "Analyse erneut ausführen" }).click();
    await expect(panel.getByText("Version 2 von 2")).toBeVisible({ timeout: 30_000 });
    const analysis = await (await page.request.get(`/api/v1/tickets/${number}/analysis`)).json();
    expect(analysis.analysis.trigger).toBe("MANUAL");
  });

  test("Wissen: Artikel anlegen, bearbeiten, in „Ähnliche Tickets & Wissen“ finden, löschen", async ({ page }) => {
    const stamp = Date.now();
    const title = `Zebradrucker${stamp} Etiketten leer`;
    await page.goto("/tickets");
    await page.getByRole("navigation", { name: "Hauptnavigation" }).getByRole("link", { name: "Wissen" }).click();
    await expect(page.getByRole("heading", { name: "Wissen" })).toBeVisible();
    await page.getByRole("link", { name: "Neuer Artikel" }).first().click();
    await page.getByLabel("Titel").fill(title);
    await page.getByRole("textbox", { name: "Inhalt des Artikels" }).fill(`Wenn der Zebradrucker${stamp} leere Etiketten druckt: Etikettensensor kalibrieren.`);
    await page.getByLabel("Status").selectOption("RELEASED");
    await page.getByRole("button", { name: "Artikel anlegen" }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.getByText("Freigegeben", { exact: true })).toBeVisible();
    await expect(page.getByText("Allgemein (alle Kunden)")).toBeVisible();

    await page.getByRole("button", { name: "Bearbeiten" }).click();
    await page.getByLabel("Titel").fill(`${title} (geprüft)`);
    await page.getByRole("button", { name: "Artikel speichern" }).click();
    await expect(page.getByRole("heading", { name: `${title} (geprüft)` })).toBeVisible();
    const articleUrl = page.url();

    // Ein Ticket mit ähnlichem Inhalt zeigt den Artikel an (Volltext – ohne KI).
    await createTicket(page, { customer: "Müller Maschinenbau GmbH", subject: `Zebradrucker${stamp} druckt leere Etiketten`, description: "Seit heute kommen nur leere Etiketten aus dem Drucker." });
    const similar = page.getByTestId("similar-list");
    await expect(similar.getByRole("link", { name: new RegExp(`${title} \\(geprüft\\)`) })).toBeVisible();
    await similar.getByRole("link", { name: new RegExp(`${title}`) }).click();
    await expect(page.getByRole("heading", { name: `${title} (geprüft)` })).toBeVisible();

    // Liste und Suche
    await page.goto("/knowledge");
    await page.getByLabel("Wissen durchsuchen").fill(`Zebradrucker${stamp}`);
    await expect(page.getByRole("link", { name: new RegExp(`${title}`) })).toBeVisible();

    // Löschen
    await page.goto(articleUrl);
    await page.getByRole("button", { name: "Löschen" }).click();
    await page.getByRole("button", { name: "Löschen" }).last().click();
    await expect(page).toHaveURL(/\/knowledge$/);
    await page.getByLabel("Wissen durchsuchen").fill(`Zebradrucker${stamp}`);
    await expect(page.getByText("Keine passenden Artikel")).toBeVisible();
  });

  test("Kundenseite: KI-Verarbeitung ausschalten – das Ticket zeigt den Grund, nichts geht an den Anbieter", async ({ page }) => {
    await enableAi(page);
    await page.goto("/customers");
    await page.getByRole("textbox", { name: "Kunden suchen" }).fill("Hansen");
    await page.getByRole("link", { name: /Hansen Elektrotechnik/ }).first().click();
    const policy = page.getByTestId("ai-policy");
    await expect(policy).toContainText("Erlaubt");
    await policy.getByRole("button", { name: "KI-Verarbeitung ausschalten" }).click();
    await page.getByRole("button", { name: "KI-Verarbeitung ausschalten" }).last().click();
    await expect(policy).toContainText("Ausgeschaltet");
    try {
      await ai("POST", "/reset");
      const stamp = Date.now();
      await createTicket(page, { customer: "Hansen Elektrotechnik GmbH", subject: `Vertraulich ${stamp}`, description: `Interna ${stamp}` });
      await expect(page.getByTestId("ai-blocked")).toContainText("Datenschutz");
      await expect(page.getByTestId("ai-panel").getByRole("button", { name: "Analyse ausführen" })).toBeDisabled();
      // Auch der Worker hat nichts übermittelt (Analyse und Suchindex).
      await page.request.post("/api/v1/admin/ai/reindex");
      await fetch(`${E2E.controlURL}/jobs/ai.embeddings`, { method: "POST" });
      const state = await ai<AiState>("GET", "/state");
      expect(state.requests.filter((r) => r.body.includes(String(stamp)))).toEqual([]);
    } finally {
      await page.goto("/customers");
      await page.getByRole("textbox", { name: "Kunden suchen" }).fill("Hansen");
      await page.getByRole("link", { name: /Hansen Elektrotechnik/ }).first().click();
      await page.getByTestId("ai-policy").getByRole("button", { name: "KI-Verarbeitung erlauben" }).click();
      await page.getByRole("button", { name: "KI-Verarbeitung erlauben" }).last().click();
      await expect(page.getByTestId("ai-policy")).toContainText("Erlaubt");
    }
  });
});
