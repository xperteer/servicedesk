import { expect, type Page } from "@playwright/test";

export type Role = "admin" | "agent";

/** Meldet über den Entwicklungsadapter an (ohne Umweg über die Oberfläche). `role`: Demo-Benutzer oder Anfang einer E-Mail-Adresse. */
export async function login(page: Page, role: Role | (string & {}) = "admin"): Promise<void> {
  const res = await page.request.get("/api/auth/dev-login");
  expect(res.ok()).toBeTruthy();
  const { users } = (await res.json()) as { users: { id: string; email: string }[] };
  const user = users.find((u) => u.email.startsWith(role));
  expect(user, `Benutzer ${role}`).toBeTruthy();
  const login = await page.request.post("/api/auth/dev-login", { data: { userId: user!.id } });
  expect(login.ok()).toBeTruthy();
}

/** Wählt in einem Auswahlfeld (Picker) den Eintrag mit dem angegebenen Text. */
export async function pick(page: Page, label: string, option: string | RegExp, search?: string): Promise<void> {
  await page.getByRole("combobox", { name: label, exact: true }).click();
  if (search) await page.getByPlaceholder(/suchen/i).last().fill(search);
  await page.getByRole("option", { name: option }).first().click();
}

/** Legt über das Formular ein Ticket an und liefert dessen Nummer. */
export async function createTicket(page: Page, input: { customer: string; subject: string; description: string }): Promise<number> {
  await page.goto("/tickets/new");
  await pick(page, "Kunde", input.customer);
  await page.getByLabel("Betreff").fill(input.subject);
  await page.getByRole("textbox", { name: "Beschreibung" }).fill(input.description);
  await page.getByRole("button", { name: "Ticket anlegen" }).click();
  await page.waitForURL(/\/tickets\/\d+$/);
  await expect(page.getByRole("heading", { name: input.subject })).toBeVisible();
  return Number(new URL(page.url()).pathname.split("/").pop());
}

export const composer = (page: Page, name: "Öffentliche Antwort" | "Interne Notiz" | "Kundennachricht") => page.getByRole("textbox", { name });

/** Sucht ein Ticket über einen eindeutigen Teil seines Betreffs und liefert seine Nummer (wartet, bis es existiert). */
export async function ticketNumberBySubject(page: Page, text: string): Promise<number> {
  let number = 0;
  await expect(async () => {
    const res = await page.request.get(`/api/v1/tickets?filter=${encodeURIComponent(JSON.stringify({ q: text }))}`);
    const { items } = (await res.json()) as { items: { number: number }[] };
    expect(items.length, `Ticket mit „${text}“ im Betreff`).toBeGreaterThan(0);
    number = items[0]!.number;
  }).toPass({ timeout: 15_000 });
  return number;
}
