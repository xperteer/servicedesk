import { expect, test } from "@playwright/test";
import { login } from "./helpers";
import { E2E } from "./support/config";

/** Einladungen per E-Mail: Mitarbeiter (Verwaltung → Benutzer) und Ansprechpartner (Kundenportal, mit Anmeldelink). */

type DirectMail = { to: string[]; subject: string; bodyHtml: string };
async function mailTo(address: string): Promise<DirectMail> {
  let found: DirectMail | undefined;
  await expect
    .poll(
      async () => {
        found = ((await (await fetch(`${E2E.controlURL}/direct-mails`)).json()) as DirectMail[]).filter((m) => m.to.includes(address)).at(-1);
        return Boolean(found);
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  return found!;
}

test.describe("Einladungen", () => {
  test("Mitarbeiter anlegen mit Einladung – E-Mail mit Adresse und Hinweis auf Microsoft", async ({ page }) => {
    const stamp = Date.now();
    const email = `neu${stamp}@xperteer.example`;
    await login(page, "admin");
    await page.goto("/admin");
    await page.getByRole("button", { name: "Benutzer anlegen" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("E-Mail", { exact: true }).fill(email);
    await dialog.getByLabel("Name").fill(`Nina Neu ${stamp}`);
    await expect(dialog.getByLabel(/Einladung per E-Mail senden/)).toBeChecked();
    await dialog.getByRole("button", { name: "Benutzer anlegen" }).click();
    await expect(page.getByText(`Einladung an ${email} gesendet`)).toBeVisible();
    const mail = await mailTo(email);
    expect(mail.subject).toBe("Einladung zum xperteer ServiceDesk");
    expect(mail.bodyHtml).toContain("Mit Microsoft anmelden");
    await expect(page.getByRole("row", { name: new RegExp(`Nina Neu ${stamp}`) })).toContainText("eingeladen");
  });

  test("Ansprechpartner freischalten mit Einladung – Link meldet im Portal an", async ({ page }) => {
    const stamp = Date.now();
    const email = `einladung${stamp}@nordwind-logistik.example`;
    await login(page, "admin");
    const list = (await (await page.request.get("/api/v1/organizations")).json()) as { items?: { id: string; name: string }[] } | { id: string; name: string }[];
    const org = (Array.isArray(list) ? list : list.items!).find((o) => o.name.startsWith("Nordwind"))!;
    expect((await page.request.post(`/api/v1/organizations/${org.id}/contacts`, { data: { firstName: "Ida", lastName: `Einladung${stamp}`, email } })).ok()).toBe(true);

    await page.goto(`/customers/${org.id}`);
    await page.getByRole("button", { name: `Ida Einladung${stamp} bearbeiten` }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Zugang zum Kundenportal").check();
    await expect(dialog.getByLabel(/Einladung per E-Mail senden/)).toBeChecked();
    await dialog.getByRole("button", { name: "Ansprechpartner speichern" }).click();
    await expect(page.getByText(`Einladung zum Kundenportal an ${email} gesendet`)).toBeVisible();
    await expect(page.getByRole("list", { name: "Benutzer des Kundenportals" })).toContainText("eingeladen");

    const mail = await mailTo(email);
    expect(mail.subject).toBe("Ihr Zugang zum xperteer Kundenportal");
    const link = /href="([^"]*\/anmelden\/link\?token=[^"]+)"/.exec(mail.bodyHtml)![1]!.replace(/&amp;/g, "&");
    await page.context().clearCookies();
    await page.goto(link);
    await page.getByRole("button", { name: "Jetzt anmelden" }).click();
    await page.waitForURL(`${E2E.portalURL}/`);
    await expect(page.getByRole("heading", { name: /Ida$/ })).toBeVisible();
  });
});
