import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test.describe("Anmeldung", () => {
  test("leitet ohne Sitzung zur Anmeldung und nach dem Login zurück zum Ziel", async ({ page }) => {
    await page.goto("/customers");
    await expect(page).toHaveURL(/\/login\?returnTo=%2Fcustomers/);
    await expect(page.getByRole("heading", { name: "xperteer ServiceDesk" })).toBeVisible();
    // Der Entwicklungsadapter ist klar gekennzeichnet.
    await expect(page.getByRole("heading", { name: "Entwicklungs-Anmeldung" })).toBeVisible();

    await page.getByRole("button", { name: /Als Alex Demo anmelden/ }).click();
    await expect(page).toHaveURL(/\/customers$/);
    await expect(page.getByRole("heading", { name: "Kunden" })).toBeVisible();
  });

  test("API antwortet ohne Sitzung mit 401", async ({ request }) => {
    const res = await request.get("/api/v1/tickets");
    expect(res.status()).toBe(401);
  });

  test("Abmelden beendet die Sitzung", async ({ page }) => {
    await login(page, "admin");
    await page.goto("/tickets");
    await page.getByRole("button", { name: /Benutzermenü/ }).click();
    await page.getByRole("menuitem", { name: "Abmelden" }).click();
    await expect(page).toHaveURL(/\/login/);
    await page.goto("/tickets");
    await expect(page).toHaveURL(/\/login/);
  });

  test("Agenten sehen die Verwaltung nicht und erhalten von der API 403", async ({ page }) => {
    await login(page, "agent");
    await page.goto("/tickets");
    await expect(page.getByRole("link", { name: "Tickets", exact: true }).first()).toBeVisible();
    await expect(page.getByRole("link", { name: "Verwaltung" })).toHaveCount(0);
    await page.goto("/admin");
    await expect(page.getByText("Dieser Bereich ist Administratoren vorbehalten")).toBeVisible();
    expect((await page.request.get("/api/v1/admin/users")).status()).toBe(403);
    expect((await page.request.post("/api/v1/exports", { data: {} })).status()).toBe(403);
  });
});
