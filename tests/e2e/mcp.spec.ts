import { expect, test } from "@playwright/test";
import { login } from "./helpers";
import { E2E } from "./support/config";

/**
 * MCP-Zugang: Token in der Verwaltung anlegen (nur einmal sichtbar), damit über /api/mcp Werkzeuge abrufen,
 * widerrufen – danach 401.
 */

test("MCP-Token anlegen, verwenden und widerrufen", async ({ page, request }) => {
  await login(page, "admin");
  await page.goto("/admin");
  await page.getByRole("tab", { name: "MCP-Zugang", exact: true }).click();
  await expect(page.getByRole("heading", { name: "MCP-Zugang" })).toBeVisible();
  await expect(page.getByText(`${E2E.baseURL}/api/mcp`).first()).toBeVisible();

  await page.getByLabel("Name", { exact: true }).fill("Grok E2E");
  await page.getByLabel("Rechte").selectOption("READ");
  await page.getByRole("button", { name: "Token anlegen" }).click();
  const dialog = page.getByRole("dialog", { name: "Token angelegt" });
  await expect(dialog).toBeVisible();
  const token = (await dialog.getByTestId("mcp-token").textContent())!.trim();
  expect(token).toMatch(/^sdm1\./);
  await dialog.getByRole("button", { name: "Fertig" }).click();
  const row = page.getByTestId("api-token-row").filter({ hasText: "Grok E2E" });
  await expect(row).toContainText("Nur lesen");
  await expect(row).toContainText("aktiv");
  await expect(page.getByText(token)).toHaveCount(0);

  const rpc = (body: unknown) => request.post(`${E2E.baseURL}/api/mcp`, { headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, data: body });
  const list = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  expect(list.status()).toBe(200);
  const names = ((await list.json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
  expect(names).toContain("tickets_suchen");
  expect(names).not.toContain("interne_notiz_anlegen");
  const search = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "kunden_suchen", arguments: {} } });
  expect(((await search.json()) as { result: { isError: boolean } }).result.isError).toBe(false);

  await page.reload();
  await page.getByRole("tab", { name: "MCP-Zugang", exact: true }).click();
  await expect(row).toContainText(/gerade eben|vor \d+ Min\./);
  await row.getByRole("button", { name: "Widerrufen" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Widerrufen" }).click();
  await expect(row).toContainText("widerrufen");
  expect((await rpc({ jsonrpc: "2.0", id: 3, method: "ping" })).status()).toBe(401);
});
