import { expect, test } from "@playwright/test";
import { login } from "./helpers";

// Smartphone-Ansicht des Arbeitsbereichs: untere Navigation und keine waagerechte Verschiebung der Seiten.
test.describe("Smartphone", () => {
  test("untere Navigation erreicht alle Bereiche ohne waagerechtes Scrollen", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await login(page, "admin");
    await page.goto("/tickets");
    const nav = page.locator("nav[data-mobile-nav]");
    await expect(nav).toBeVisible();

    const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
    for (const name of ["Tickets", "E-Mail", "Kunden", "Wissen"]) {
      await nav.getByRole("link", { name }).click();
      await page.waitForLoadState("networkidle");
      expect(await noOverflow(), `waagerechte Verschiebung auf „${name}“`).toBe(true);
    }
  });
});
