import { expect, test, type Page } from "@playwright/test";
import { login } from "./helpers";
import { E2E } from "./support/config";

/** Kundenportal: Anmeldung ohne Microsoft-Konto – mit Code bzw. Link aus der E-Mail (gesendet über den Graph-Nachbau). */

type DirectMail = { to: string[]; subject: string; bodyHtml: string };
async function mailsTo(address: string): Promise<DirectMail[]> {
  const res = await fetch(`${E2E.controlURL}/direct-mails`);
  return ((await res.json()) as DirectMail[]).filter((m) => m.to.includes(address));
}
async function latestMail(address: string, count: number): Promise<DirectMail> {
  await expect.poll(async () => (await mailsTo(address)).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(count);
  return (await mailsTo(address)).at(-1)!;
}

test.describe.serial("Kundenportal: Anmeldung per E-Mail", () => {
  const stamp = Date.now();
  const email = `mail${stamp}@nordwind-logistik.example`;

  test("Ansprechpartner ohne Microsoft-Konto freischalten", async ({ page }) => {
    await login(page, "admin");
    const list = (await (await page.request.get("/api/v1/organizations")).json()) as { items?: { id: string; name: string }[] } | { id: string; name: string }[];
    const org = (Array.isArray(list) ? list : list.items!).find((o) => o.name.startsWith("Nordwind"))!;
    expect((await page.request.post(`/api/v1/organizations/${org.id}/contacts`, { data: { firstName: "Paula", lastName: `Postfach${stamp}`, email, portalAccess: true } })).ok()).toBe(true);
  });

  test("mit Code aus der E-Mail anmelden", async ({ page }) => {
    await page.goto(`${E2E.portalURL}/anmelden`);
    await page.getByLabel("E-Mail-Adresse", { exact: true }).fill(email);
    await page.getByRole("button", { name: "Anmeldelink per E-Mail senden" }).click();
    await expect(page.getByText("Bitte prüfen Sie Ihr Postfach")).toBeVisible();
    const mail = await latestMail(email, 1);
    expect(mail.subject).toBe("Ihr Anmeldelink für das xperteer Kundenportal");
    const code = /letter-spacing:6px[^>]*>(\d{6})</.exec(mail.bodyHtml)![1]!;
    await page.getByLabel("Code aus der E-Mail").fill(code);
    await page.locator('[data-portal-email-login="code"]').getByRole("button", { name: "Anmelden", exact: true }).click();
    await page.waitForURL(`${E2E.portalURL}/`);
    await expect(page.getByRole("heading", { name: /Paula$/ })).toBeVisible();
  });

  test("mit dem Link aus der E-Mail anmelden – erst der Klick meldet an", async ({ page }) => {
    await page.goto(`${E2E.portalURL}/anmelden`);
    await page.getByLabel("E-Mail-Adresse", { exact: true }).fill(email);
    await page.getByRole("button", { name: "Anmeldelink per E-Mail senden" }).click();
    const mail = await latestMail(email, 2);
    const link = /href="([^"]*\/anmelden\/link\?token=[^"]+)"/.exec(mail.bodyHtml)![1]!.replace(/&amp;/g, "&");
    await page.goto(link);
    await expect(page.getByRole("heading", { name: "Anmeldung bestätigen" })).toBeVisible();
    // Ohne Klick keine Sitzung.
    expect((await page.context().cookies()).some((c) => c.name.includes("sd_portal"))).toBe(false);
    await page.getByRole("button", { name: "Jetzt anmelden" }).click();
    await page.waitForURL(`${E2E.portalURL}/`);
    await expect(page.getByRole("heading", { name: /Paula$/ })).toBeVisible();
  });

  test("falscher Code: verständliche Meldung, keine Anmeldung", async ({ page }: { page: Page }) => {
    await page.goto(`${E2E.portalURL}/anmelden`);
    await page.getByLabel("E-Mail-Adresse", { exact: true }).fill(email);
    await page.getByRole("button", { name: "Anmeldelink per E-Mail senden" }).click();
    await latestMail(email, 3);
    await page.getByLabel("Code aus der E-Mail").fill("000000");
    await page.locator('[data-portal-email-login="code"]').getByRole("button", { name: "Anmelden", exact: true }).click();
    await expect(page.locator('[data-portal-email-login="code"]').getByRole("alert")).toContainText("ungültig oder abgelaufen");
  });
});
