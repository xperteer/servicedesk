import { expect, test, type Page } from "@playwright/test";
import { composer, createTicket, login, pick, ticketNumberBySubject } from "./helpers";
import { solidPng } from "../support/png";
import { mail } from "./support/mail";

/**
 * E-Mail über Microsoft Graph – gegen den Graph-Nachbau (`tests/support/fake-graph.ts`). Abruf und Versand
 * erledigt der echte Worker; die Tests lassen seine Jobs nur sofort laufen, statt auf den Zeitplan zu warten.
 */

const mailSection = (page: Page) => page.getByRole("region", { name: "E-Mail-Versand" });
const publicReply = (page: Page, text: string | RegExp) => page.getByRole("article", { name: /Öffentliche Antwort von/ }).filter({ hasText: text });
const customerMessage = (page: Page, text: string | RegExp) => page.getByRole("article", { name: /Nachricht vom Kunden von/ }).filter({ hasText: text });
const inboxList = (page: Page) => page.getByRole("list", { name: "Eingegangene E-Mails" });
const mailNav = (page: Page) => page.getByRole("navigation", { name: "Hauptnavigation" }).getByRole("link", { name: /E-Mail-Eingang/ });
const mailStatus = async (page: Page) => (await (await page.request.get("/api/v1/mail/status")).json()) as { enabled: boolean; canTriage: boolean; counts: { unassigned: number; failedInbound: number; failedOutbound: number; queuedOutbound: number } };

test.beforeEach(async () => {
  // Nichts aus früheren Tests darf noch auf den Versand warten oder eingespeiste Fehler abbekommen.
  await mail.clear();
  await mail.flushOutbound();
});

test.describe("E-Mail: Antworten", () => {
  test.beforeEach(async ({ page }) => {
    await login(page, "admin");
  });

  test("Öffentliche Antwort per E-Mail: Empfänger und Betreff vor dem Senden, danach „Gesendet“", async ({ page }) => {
    const subject = `E2E Mail Antwort ${Date.now()}`;
    const number = await createTicket(page, { customer: "Müller Maschinenbau GmbH", subject, description: "Bitte um Rückmeldung per E-Mail." });

    // Vorbelegt: Hauptansprechpartner als Empfänger, Versand eingeschaltet, Betreff mit Ticketkennung.
    const section = mailSection(page);
    await expect(section.getByLabel("Per E-Mail senden")).toBeChecked();
    await expect(section).toContainText("s.weber@mueller-maschinenbau.example");
    await expect(section).toContainText(`${subject} [SD-${number}]`);
    await expect(section).toContainText(`Absender ${mail.address}`);
    await expect(page.getByRole("button", { name: "Antwort senden", exact: true })).toBeVisible();

    // CC: Vorschlag aus den Ansprechpartnern des Kunden und frei eingegebene Adresse.
    await section.getByRole("button", { name: "CC hinzufügen" }).click();
    const cc = section.getByRole("combobox", { name: "CC", exact: true });
    await cc.fill("koch");
    await page.getByRole("option", { name: /Tobias Koch/ }).click();
    await expect(section).toContainText("t.koch@mueller-maschinenbau.example");
    // Entfernen und per Tastatur erneut wählen (Pfeil nach unten, Enter).
    await section.getByRole("button", { name: "t.koch@mueller-maschinenbau.example aus „CC“ entfernen" }).click();
    await expect(section).not.toContainText("t.koch@mueller-maschinenbau.example");
    await cc.fill("tobias");
    await cc.press("ArrowDown");
    await cc.press("Enter");
    await expect(section).toContainText("t.koch@mueller-maschinenbau.example");
    await cc.fill("kaputte-adresse");
    await cc.press("Enter");
    await expect(section.getByRole("alert")).toContainText("„kaputte-adresse“ ist keine gültige E-Mail-Adresse.");
    await cc.fill("extern@partner.example");
    await cc.press("Enter");
    await expect(section.getByRole("alert")).toHaveCount(0);
    await expect(section).toContainText("extern@partner.example");
    // Das Support-Postfach selbst ist nie Empfänger.
    await cc.fill(mail.address);
    await cc.press("Enter");
    await expect(section.getByRole("alert")).toContainText("Das Support-Postfach selbst kann nicht Empfänger sein.");
    await cc.fill("");
    // Geänderte Empfänger bleiben wie der Entwurf erhalten, wenn man das Ticket verlässt und zurückkehrt.
    await page.goto("/tickets");
    await page.goto(`/tickets/${number}`);
    await expect(mailSection(page)).toContainText("extern@partner.example");

    // Der Versand selbst dauert einen Moment: Der Zustand ist an der Antwort ablesbar und aktualisiert sich von selbst.
    await mail.delayNext({ method: "POST", path: "/send$", ms: 3000 });
    await composer(page, "Öffentliche Antwort").fill("Guten Tag Frau Weber, wir melden uns bis morgen.");
    await page.getByRole("button", { name: "Antwort senden", exact: true }).click();
    const reply = publicReply(page, "wir melden uns bis morgen");
    await expect(reply).toBeVisible();
    const flushed = mail.flushOutbound();
    await expect(reply.getByRole("status")).toContainText("wird gesendet");
    await flushed;
    await expect(reply.getByRole("status")).toContainText("Gesendet an s.weber@mueller-maschinenbau.example (+2 in CC)", { timeout: 20_000 });
    await expect(reply.locator("xpath=..")).toHaveAttribute("data-delivery", "mail");

    // Genau das wurde an Microsoft Graph übergeben.
    const sent = (await mail.sent()).find((m) => m.subject === `${subject} [SD-${number}]`);
    expect(sent).toBeTruthy();
    expect(sent!.to).toEqual(["s.weber@mueller-maschinenbau.example"]);
    expect(sent!.cc).toEqual(["t.koch@mueller-maschinenbau.example", "extern@partner.example"]);
    expect(sent!.bodyHtml).toContain("wir melden uns bis morgen");

    // Was gesendet wurde, lässt sich ansehen; die CC-Empfänger sind am Ticket gemerkt.
    await reply.getByRole("button", { name: "E-Mail anzeigen" }).click();
    const dialog = page.getByRole("dialog", { name: "Gesendete E-Mail" });
    await expect(dialog).toContainText(`${subject} [SD-${number}]`);
    await expect(dialog).toContainText("extern@partner.example");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("combobox", { name: "E-Mail-CC" })).toContainText("extern@partner.example");
    // Für die nächste Antwort sind die CC-Empfänger vorbelegt.
    await expect(mailSection(page)).toContainText("t.koch@mueller-maschinenbau.example");
  });

  test("Antwort nur dokumentieren: kein Versand, im Verlauf als „nur dokumentiert“ erkennbar", async ({ page }) => {
    const subject = `E2E Mail Dokumentiert ${Date.now()}`;
    const number = await createTicket(page, { customer: "Müller Maschinenbau GmbH", subject, description: "Rückruf erbeten." });
    const section = mailSection(page);
    await expect(page.getByRole("button", { name: "Antwort senden", exact: true })).toBeVisible();

    // Versand abwählen: Schaltfläche und Hinweis sagen, was geschieht.
    await section.getByLabel("Per E-Mail senden").uncheck();
    await expect(section).toContainText("Die Antwort wird nur im Ticket dokumentiert – der Kunde erhält keine E-Mail.");
    await expect(section.getByRole("combobox", { name: "An", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Antwort senden", exact: true })).toHaveCount(0);
    await composer(page, "Öffentliche Antwort").fill("Telefonisch geklärt, nur zur Dokumentation.");
    await page.getByRole("button", { name: "Antwort dokumentieren", exact: true }).click();

    const reply = publicReply(page, "Telefonisch geklärt");
    await expect(reply).toContainText("nur dokumentiert");
    await expect(reply.locator("xpath=..")).toHaveAttribute("data-delivery", "documented");
    await expect(reply.getByRole("status")).toHaveCount(0);
    await mail.flushOutbound();
    expect((await mail.sent()).some((m) => m.subject.includes(subject))).toBe(false);
    const timeline = (await (await page.request.get(`/api/v1/tickets/${number}/timeline`)).json()) as { comments: { mail: unknown }[] };
    expect(timeline.comments.every((c) => c.mail === null)).toBe(true);

    // Ohne Ansprechpartner gibt es keinen Empfänger: Der Versand ist aus und erklärt, warum.
    await page.getByRole("combobox", { name: "Ansprechpartner" }).click();
    await page.getByRole("option", { name: "Auswahl entfernen" }).click();
    await expect(section.getByLabel("Per E-Mail senden")).not.toBeChecked();
    await expect(section).toContainText("Kein Empfänger bekannt");
    await expect(page.getByRole("button", { name: "Antwort dokumentieren", exact: true })).toBeVisible();

    // Interne Notizen zeigen nichts zum E-Mail-Versand und lassen sich über die API nicht versenden.
    await page.getByRole("tab", { name: "Interne Notiz" }).click();
    await expect(mailSection(page)).toHaveCount(0);
    const res = await page.request.post(`/api/v1/tickets/${number}/comments`, { data: { kind: "INTERNAL_NOTE", bodyHtml: "<p>intern</p>", email: { send: true, to: ["s.weber@mueller-maschinenbau.example"] } } });
    expect(res.status()).toBe(400);
  });

  test("Anhänge: Größe im Blick; zu groß für eine E-Mail sperrt das Senden mit klarer Meldung", async ({ page }) => {
    const subject = `E2E Mail Anhang ${Date.now()}`;
    const number = await createTicket(page, { customer: "Müller Maschinenbau GmbH", subject, description: "Anhänge per E-Mail." });
    await composer(page, "Öffentliche Antwort").fill("Die Auswertung liegt bei.");
    const send = page.getByRole("button", { name: "Antwort senden", exact: true });

    // Kleine Datei: wird mitgesendet, die Obergrenze steht dabei (in dieser Testumgebung 1 MB).
    await page.locator('input[type="file"]').setInputFiles({ name: "auswertung.csv", mimeType: "text/csv", buffer: Buffer.from("Artikel;Menge\nA-100;3\n") });
    await expect(page.getByText(/Die Anhänge werden mit der E-Mail gesendet \(\d+ B von höchstens 1 MB\)\./)).toBeVisible();
    await expect(send).toBeEnabled();

    // Zusammen zu groß: Meldung mit der Grenze, Senden gesperrt – Dokumentieren ohne E-Mail bleibt möglich.
    await page.locator('input[type="file"]').setInputFiles({ name: "protokoll.log", mimeType: "text/plain", buffer: Buffer.alloc(1_300_000, "x") });
    const warning = page.getByRole("alert").filter({ hasText: "per E-Mail lassen sich höchstens 1 MB senden" });
    await expect(warning).toContainText("Die Anhänge sind zusammen 1,2 MB groß");
    await expect(send).toBeDisabled();
    await mailSection(page).getByLabel("Per E-Mail senden").uncheck();
    await expect(warning).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Antwort dokumentieren", exact: true })).toBeEnabled();
    await mailSection(page).getByLabel("Per E-Mail senden").check();
    await expect(send).toBeDisabled();

    // Große Datei entfernen: Jetzt geht die Antwort mit dem verbliebenen Anhang hinaus.
    await page.getByRole("button", { name: "protokoll.log entfernen" }).click();
    await expect(warning).toHaveCount(0);
    await send.click();
    const reply = publicReply(page, "Die Auswertung liegt bei.");
    await expect(reply.getByRole("link", { name: /auswertung\.csv/ })).toBeVisible();
    await mail.flushOutbound();
    await expect(reply.getByRole("status")).toContainText("Gesendet an s.weber@mueller-maschinenbau.example", { timeout: 20_000 });
    const sent = (await mail.sent()).find((m) => m.subject === `${subject} [SD-${number}]`);
    expect(sent!.attachments.map((a) => a.name)).toEqual(["auswertung.csv"]);
  });

  test("Fehlgeschlagener Versand: Grund an der Antwort, im Ausgang und als Benachrichtigung – „Erneut senden“ holt ihn nach", async ({ page }) => {
    const subject = `E2E Mail Fehlschlag ${Date.now()}`;
    await createTicket(page, { customer: "Nordwind Logistik AG", subject, description: "Versand schlägt zunächst fehl." });
    const before = (await mailStatus(page)).counts.failedOutbound;

    // Microsoft Graph lehnt das Senden einmal endgültig ab (fehlende Berechtigung).
    await mail.failNext({ method: "POST", path: "/send$", status: 403, code: "ErrorAccessDenied" });
    await composer(page, "Öffentliche Antwort").fill("Diese Antwort kommt erst im zweiten Anlauf an.");
    await page.getByRole("button", { name: "Antwort senden", exact: true }).click();
    const reply = publicReply(page, "erst im zweiten Anlauf");
    await expect(reply).toBeVisible();
    await mail.flushOutbound();
    const state = reply.getByRole("status");
    await expect(state).toHaveAttribute("data-mail-status", "FAILED", { timeout: 20_000 });
    await expect(state).toContainText("E-Mail an jan.petersen@nordwind-logistik.example wurde nicht gesendet");
    await expect(state).toContainText("403");
    expect((await mailStatus(page)).counts.failedOutbound).toBe(before + 1);

    // Der Verfasser wird benachrichtigt; die Benachrichtigung führt zum Ticket.
    await page.getByRole("button", { name: /Benachrichtigungen/ }).click();
    await expect(page.getByRole("button", { name: /E-Mail konnte nicht gesendet werden/ }).filter({ hasText: subject }).first()).toBeVisible();
    await page.keyboard.press("Escape");

    // Im Ausgang des E-Mail-Eingangs steht die E-Mail mit Grund und lässt sich dort erneut senden.
    await mailNav(page).click();
    await page.getByRole("tab", { name: /Ausgang/ }).click();
    await page.getByRole("list", { name: "Ausgehende E-Mails" }).getByRole("button", { name: new RegExp(subject) }).click();
    const detail = page.getByRole("region", { name: "Ausgewählte E-Mail" });
    await expect(detail).toContainText("Diese E-Mail wurde nicht gesendet.");
    await expect(detail).toContainText("Diese Antwort kommt erst im zweiten Anlauf an.");
    await detail.getByRole("button", { name: "Erneut senden" }).click();
    await expect(page.getByText("E-Mail wird erneut gesendet")).toBeVisible();
    await mail.flushOutbound();
    // Die Anzeige folgt dem Versand von selbst.
    await expect(detail.locator('[data-mail-status="SENT"]')).toBeVisible({ timeout: 20_000 });
    expect((await mailStatus(page)).counts.failedOutbound).toBe(before);

    // Zurück im Ticket: Die Antwort ist gesendet.
    await detail.getByRole("link", { name: /Ticket #\d+ öffnen/ }).click();
    await expect(publicReply(page, "erst im zweiten Anlauf").getByRole("status")).toContainText("Gesendet an jan.petersen@nordwind-logistik.example");
    expect((await mail.sent()).filter((m) => m.subject.includes(subject))).toHaveLength(1);
  });

  test("„Erneut senden“ direkt an der Antwort im Ticket", async ({ page }) => {
    const subject = `E2E Mail Wiederholung ${Date.now()}`;
    await createTicket(page, { customer: "Nordwind Logistik AG", subject, description: "Erneut senden im Ticket." });
    await mail.failNext({ method: "POST", path: "/send$", status: 403, code: "ErrorAccessDenied" });
    await composer(page, "Öffentliche Antwort").fill("Zweiter Versuch direkt aus dem Ticket.");
    await page.getByRole("button", { name: "Antwort senden", exact: true }).click();
    const reply = publicReply(page, "Zweiter Versuch direkt aus dem Ticket");
    await expect(reply).toBeVisible();
    await mail.flushOutbound();
    await expect(reply.getByRole("status")).toHaveAttribute("data-mail-status", "FAILED", { timeout: 20_000 });
    await reply.getByRole("button", { name: "Erneut senden" }).click();
    await mail.flushOutbound();
    await expect(reply.getByRole("status")).toContainText("Gesendet an jan.petersen@nordwind-logistik.example", { timeout: 20_000 });
    await page.getByLabel("Änderungen anzeigen").check();
    await expect(page.getByText(/hat eine E-Mail erneut in den Versand gestellt/)).toBeVisible();
  });
});

test.describe("E-Mail: Zustellung", () => {
  test("Unzustellbarkeitsbericht: Die gesendete Antwort gilt als nicht zugestellt – mit Systemnotiz, Bericht und Benachrichtigung", async ({ page }) => {
    await login(page, "admin");
    const subject = `E2E Mail Unzustellbar ${Date.now()}`;
    await createTicket(page, { customer: "Hansen Elektrotechnik GmbH", subject, description: "Antwort kommt als unzustellbar zurück." });
    await composer(page, "Öffentliche Antwort").fill("Diese E-Mail erreicht den Empfänger nicht.");
    await page.getByRole("button", { name: "Antwort senden", exact: true }).click();
    const reply = publicReply(page, "erreicht den Empfänger nicht");
    await expect(reply).toBeVisible();
    await mail.flushOutbound();
    await expect(reply.getByRole("status")).toContainText("Gesendet an lars.nielsen@hansen-elektro.example", { timeout: 20_000 });
    const sent = (await mail.sent()).find((m) => m.subject.includes(subject))!;

    await mail.deliver({
      from: { address: "postmaster@hansen-elektro.example", name: "Mail Delivery Subsystem" },
      subject: `Unzustellbar: ${sent.subject}`,
      text: "Ihre Nachricht an lars.nielsen@hansen-elektro.example konnte nicht zugestellt werden: 550 5.1.1 Postfach unbekannt.",
      inReplyTo: sent.internetMessageId,
      headers: { "Content-Type": "multipart/report; report-type=delivery-status" },
    });
    await expect(async () => {
      await page.reload();
      await expect(reply.getByRole("status")).toHaveAttribute("data-mail-status", "FAILED", { timeout: 3_000 });
    }).toPass({ timeout: 20_000 });
    await expect(reply.getByRole("status")).toContainText("E-Mail an lars.nielsen@hansen-elektro.example wurde nicht zugestellt");
    await expect(reply.getByRole("status")).toContainText("550 5.1.1 Postfach unbekannt");

    // Interne Systemnotiz mit dem Bericht; der Verfasser wird benachrichtigt.
    await expect(page.getByText(/ist ein Unzustellbarkeitsbericht eingegangen/)).toBeVisible();
    await page.getByRole("button", { name: "Bericht anzeigen" }).click();
    const report = page.getByRole("dialog", { name: "Eingegangene E-Mail" });
    await expect(report).toContainText("postmaster@hansen-elektro.example");
    await expect(report).toContainText("550 5.1.1 Postfach unbekannt");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /Benachrichtigungen/ }).click();
    await expect(page.getByRole("button", { name: /E-Mail konnte nicht zugestellt werden/ }).filter({ hasText: subject }).first()).toBeVisible();
  });
});

test.describe("E-Mail: Eingang", () => {
  test.beforeEach(async ({ page }) => {
    await login(page, "admin");
  });

  test("E-Mail eines bekannten Ansprechpartners wird zum Ticket; Antwort des Kunden erscheint mit „Original anzeigen“", async ({ page }) => {
    const stamp = Date.now();
    const subject = `Etikettendruck Eingang${stamp}`;
    await mail.deliver({
      from: { address: "h.schmitt@baeckerei-schmitt.example", name: "Helga Schmitt" },
      cc: ["filiale@baeckerei-schmitt.example"],
      subject,
      html: `<p>Guten Tag,</p><p>der Etikettendrucker in der Filiale druckt seit heute <b>keine Barcodes</b> mehr.</p><img src="https://tracker.example/pixel.gif" alt=""><img src="https://baeckerei-schmitt.example/logo.png" alt="Firmenlogo"><img src="x" onerror="window.__xss = 1"><script>window.__xss = 1</script><p>Viele Grüße<br>Helga Schmitt</p>`,
      attachments: [{ name: "etikett-foto.txt", contentType: "text/plain", data: Buffer.from("Beispielausdruck ohne Barcode\n") }],
    });
    const number = await ticketNumberBySubject(page, `Eingang${stamp}`);

    // Benachrichtigung „Neues Ticket per E-Mail“ führt zum Ticket.
    await page.goto("/tickets");
    await page.getByRole("button", { name: /Benachrichtigungen/ }).click();
    await page.getByRole("button", { name: /Neues Ticket per E-Mail/ }).filter({ hasText: subject }).click();
    await expect(page).toHaveURL(new RegExp(`/tickets/${number}$`));
    await expect(page.getByRole("heading", { name: subject })).toBeVisible();

    // Kanal „E-Mail“, Absender als Ansprechpartner, weitere Empfänger als CC gemerkt.
    await expect(page.getByRole("combobox", { name: "Kanal" })).toContainText("E-Mail");
    await expect(page.getByRole("combobox", { name: "Ansprechpartner" })).toContainText("Helga Schmitt");
    await expect(page.getByRole("combobox", { name: "E-Mail-CC" })).toContainText("filiale@baeckerei-schmitt.example");

    // Die Nachricht ist als E-Mail des Kunden gekennzeichnet; entfernte Inhalte und Skripte sind entfernt.
    const first = customerMessage(page, "keine Barcodes");
    await expect(first).toContainText("Kunde · per E-Mail");
    await expect(first).toContainText("von h.schmitt@baeckerei-schmitt.example");
    await expect(first.locator("xpath=..")).toHaveAttribute("data-delivery", "mail");
    await expect(first).toContainText("[Bild: Firmenlogo]");
    await expect(first.locator("img")).toHaveCount(0);
    await expect(first.getByRole("link", { name: /etikett-foto\.txt/ })).toBeVisible();
    await first.getByRole("button", { name: "Empfänger" }).click();
    await expect(first).toContainText(mail.address);
    await expect(first).toContainText("filiale@baeckerei-schmitt.example");

    // Antwort per E-Mail; der Kunde antwortet darauf mit zitiertem Verlauf.
    await expect(mailSection(page)).toContainText("h.schmitt@baeckerei-schmitt.example");
    await composer(page, "Öffentliche Antwort").fill("Bitte nennen Sie uns das Druckermodell.");
    await page.getByRole("button", { name: "Antwort senden", exact: true }).click();
    const reply = publicReply(page, "Druckermodell");
    await expect(reply).toBeVisible();
    await mail.flushOutbound();
    await expect(reply.getByRole("status")).toContainText("Gesendet an h.schmitt@baeckerei-schmitt.example", { timeout: 20_000 });
    const sent = (await mail.sent()).find((m) => m.subject.includes(`Eingang${stamp}`));
    expect(sent?.subject).toBe(`AW: ${subject} [SD-${number}]`);

    await mail.deliver({
      from: { address: "h.schmitt@baeckerei-schmitt.example", name: "Helga Schmitt" },
      subject: `AW: ${sent!.subject}`,
      inReplyTo: sent!.internetMessageId,
      references: [sent!.internetMessageId],
      uniqueHtml: "<p>Es ist ein Zebra ZD421.</p>",
      html: `<p>Es ist ein Zebra ZD421.</p><hr><p>Von: Support</p><blockquote><p>Bitte nennen Sie uns das Druckermodell.</p><p>ZITAT-NUR-IM-ORIGINAL</p></blockquote>`,
    });
    const answer = customerMessage(page, "Zebra ZD421");
    // Der Verlauf aktualisiert sich regelmäßig; hier nicht darauf warten.
    await expect(async () => {
      await page.reload();
      await expect(answer).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 20_000 });
    // In die Unterhaltung kommt nur der neue Teil; das vollständige Original bleibt abrufbar.
    await expect(answer).not.toContainText("ZITAT-NUR-IM-ORIGINAL");
    await answer.getByRole("button", { name: "Original anzeigen" }).click();
    const original = page.getByRole("dialog", { name: "Eingegangene E-Mail" });
    await expect(original).toContainText("ZITAT-NUR-IM-ORIGINAL");
    await expect(original).toContainText("Helga Schmitt <h.schmitt@baeckerei-schmitt.example>");
    await original.getByRole("button", { name: "Kopfzeilen" }).click();
    await expect(original).toContainText("in-reply-to");
    await expect(original).toContainText(sent!.internetMessageId);
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  });

  test("Nicht zugeordnete E-Mail: Kunde zuordnen mit neuem Ansprechpartner und Domain – das Ticket öffnet sich", async ({ page }) => {
    const stamp = Date.now();
    const domain = `neukunde${stamp}.example`;
    const subject = `Angebot Schnittstelle Triage${stamp}`;
    const delivered = await mail.deliver({
      from: { address: `nora.neu@${domain}`, name: "Nora Neu" },
      subject,
      html: "<p>Guten Tag,</p><p>wir suchen einen Partner für die DATEV-Schnittstelle.</p>",
      attachments: [{ name: "anforderungen.txt", contentType: "text/plain", data: Buffer.from("Anforderungen an die Schnittstelle\n") }],
    });
    expect(delivered.id).toBeTruthy();
    await page.goto("/tickets");
    await expect(mailNav(page)).toHaveAccessibleName(/E-Mail-Eingang, \d+ zu bearbeiten/);

    // Die Benachrichtigung führt in den E-Mail-Eingang – mit dieser E-Mail geöffnet.
    await page.getByRole("button", { name: /Benachrichtigungen/ }).click();
    await page.getByRole("button", { name: /E-Mail ohne Kundenzuordnung/ }).filter({ hasText: subject }).click();
    await expect(page).toHaveURL(/\/mail\?message=/);
    await expect(page.getByRole("tab", { name: /Nicht zugeordnet/ })).toHaveAttribute("aria-selected", "true");
    const detail = page.getByRole("region", { name: "Ausgewählte E-Mail" });
    await expect(detail.getByRole("heading", { name: subject })).toBeVisible();
    await expect(inboxList(page).getByRole("button", { name: new RegExp(subject) })).toHaveAttribute("aria-current", "true");
    await expect(detail).toContainText("Nicht zugeordnet.");
    await expect(detail).toContainText(`Nora Neu <nora.neu@${domain}>`);
    await expect(detail).toContainText("DATEV-Schnittstelle");
    await expect(detail).toContainText("Diese E-Mail hat Anhänge.");

    // Kunde zuordnen: Absender als Ansprechpartner (Name aus der E-Mail vorbelegt), Domain beim Kunden hinterlegen.
    await detail.getByRole("button", { name: "Kunde zuordnen" }).click();
    const dialog = page.getByRole("dialog", { name: "E-Mail einem Kunden zuordnen" });
    await expect(dialog.getByRole("button", { name: "Zuordnen und Ticket anlegen" })).toBeDisabled();
    await pick(page, "Kunde", "Hansen Elektrotechnik GmbH");
    await expect(dialog.getByLabel("Absender als neuen Ansprechpartner anlegen")).toBeChecked();
    await expect(dialog.getByLabel("Vorname")).toHaveValue("Nora");
    await expect(dialog.getByLabel("Nachname")).toHaveValue("Neu");
    await dialog.getByLabel("Nachname").fill("Neumann");
    await dialog.getByLabel(new RegExp(`Domain ${domain} beim Kunden hinterlegen`)).check();
    await expect(dialog).toContainText("Künftige E-Mails von Absendern dieser Domain werden dann automatisch „Hansen Elektrotechnik GmbH“ zugeordnet");
    await dialog.getByRole("button", { name: "Zuordnen und Ticket anlegen" }).click();
    await expect(dialog.getByRole("status")).toContainText(/Ticket #\d+ wurde angelegt/);
    await dialog.getByRole("button", { name: /Ticket #\d+ öffnen/ }).click();

    // Das neue Ticket: Betreff und Text der E-Mail, Kanal E-Mail, neuer Ansprechpartner, Anhang übernommen.
    await page.waitForURL(/\/tickets\/\d+$/);
    await expect(page.getByRole("heading", { name: subject })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Kanal" })).toContainText("E-Mail");
    await expect(page.getByRole("region", { name: "Kunde", exact: true })).toContainText("Hansen Elektrotechnik GmbH");
    await expect(page.getByRole("region", { name: "Kunde", exact: true })).toContainText("Nora Neumann");
    const message = customerMessage(page, "DATEV-Schnittstelle");
    await expect(message.getByRole("link", { name: /anforderungen\.txt/ })).toBeVisible();
    await expect(mailSection(page)).toContainText(`nora.neu@${domain}`);

    // Die hinterlegte Domain wirkt: Die nächste E-Mail eines Kollegen wird von selbst zum Ticket dieses Kunden.
    await mail.deliver({ from: { address: `kollege@${domain}`, name: "Karl Kollege" }, subject: `Nachfrage Triage${stamp}`, text: "Gibt es schon einen Termin?" });
    const second = await ticketNumberBySubject(page, `Nachfrage Triage${stamp}`);
    await page.goto(`/tickets/${second}`);
    await expect(page.getByRole("region", { name: "Kunde", exact: true })).toContainText("Hansen Elektrotechnik GmbH");
    await expect(page.getByRole("region", { name: "Kunde", exact: true })).toContainText("Karl Kollege");
  });

  test("Von einem Mitarbeiter weitergeleitete E-Mail: „Nicht zugeordnet“ zeigt den ursprünglichen Absender und ordnet ihn zu", async ({ page }) => {
    const stamp = Date.now();
    const domain = `weitergeleitet${stamp}.example`;
    await mail.deliver({
      from: { address: "agent@demo.xperteer.local", name: "Kim Beispiel" },
      subject: `WG: Lizenzfrage Weiterleitung${stamp}`,
      // Im Mandanten angemeldet gesendet – so stempelt Exchange Online interne E-Mails.
      headers: { "X-MS-Exchange-Organization-AuthAs": "Internal" },
      html:
        `<p>Hallo Support, bitte übernehmen – Gruß Kim</p><div style="border-top:solid #E1E1E1 1.0pt"><p><b>Von:</b> Olga Ohnesorg &lt;olga@${domain}&gt;<br><b>Gesendet:</b> Montag, 20. Oktober 2026 10:15<br><b>An:</b> Kim Beispiel &lt;agent@demo.xperteer.local&gt;<br><b>Betreff:</b> Lizenzfrage Weiterleitung${stamp}</p></div>` +
        "<p>Guten Tag, wie viele Lizenzen brauchen wir für den zweiten Standort?</p>",
    });

    await page.goto("/tickets");
    await mailNav(page).click();
    const row = inboxList(page).getByRole("button", { name: new RegExp(`Lizenzfrage Weiterleitung${stamp}`) });
    await expect(row).toContainText("Weitergeleitet · ursprünglich von Olga Ohnesorg");
    await row.click();
    const detail = page.getByRole("region", { name: "Ausgewählte E-Mail" });
    await expect(detail).toContainText(`Nicht zugeordnet. Von Kim Beispiel weitergeleitete E-Mail von olga@${domain}: Der Absender ist keinem Kunden zugeordnet.`);
    const origin = detail.getByTestId("forward-origin");
    await expect(origin).toContainText("Von Kim Beispiel weitergeleitet. Ursprünglicher Absender:");
    await expect(origin).toContainText(`Olga Ohnesorg <olga@${domain}>`);
    await expect(origin).toContainText("gesendet Montag, 20. Oktober 2026 10:15");
    await expect(origin).toContainText("Zugeordnet wird dem ursprünglichen Absender");

    // Kunde zuordnen: Der ursprüngliche Absender ist vorbelegt.
    await detail.getByRole("button", { name: "Kunde zuordnen" }).click();
    const dialog = page.getByRole("dialog", { name: "E-Mail einem Kunden zuordnen" });
    await expect(dialog).toContainText(`E-Mail von Olga Ohnesorg <olga@${domain}> (weitergeleitet von Kim Beispiel): Lizenzfrage Weiterleitung${stamp}`);
    await pick(page, "Kunde", "Hansen Elektrotechnik GmbH");
    await expect(dialog.getByLabel("Absender als neuen Ansprechpartner anlegen")).toBeChecked();
    await expect(dialog.getByLabel("Vorname")).toHaveValue("Olga");
    await expect(dialog.getByLabel("Nachname")).toHaveValue("Ohnesorg");
    await expect(dialog).toContainText(`E-Mail-Adresse: olga@${domain}`);
    await dialog.getByRole("button", { name: "Zuordnen und Ticket anlegen" }).click();
    await dialog.getByRole("button", { name: /Ticket #\d+ öffnen/ }).click();

    // Im Ticket: Text der Kundin als ihre Nachricht (mit Vermerk), Text des Mitarbeiters als interne Notiz.
    await page.waitForURL(/\/tickets\/\d+$/);
    await expect(page.getByRole("heading", { name: `Lizenzfrage Weiterleitung${stamp}` })).toBeVisible();
    await expect(page.getByRole("region", { name: "Kunde", exact: true })).toContainText("Olga Ohnesorg");
    const message = customerMessage(page, "zweiten Standort");
    await expect(message).toContainText(`von olga@${domain}`);
    await expect(message.getByTestId("forwarded-by")).toHaveText("per Weiterleitung von Kim Beispiel übernommen; ursprünglich gesendet am Montag, 20. Oktober 2026 10:15");
    await expect(message).not.toContainText("bitte übernehmen");
    await expect(page.getByRole("article", { name: /Interne Notiz von Kim Beispiel/ })).toContainText("bitte übernehmen");
    await expect(mailSection(page)).toContainText(`olga@${domain}`);
    await expect(mailSection(page)).not.toContainText("agent@demo.xperteer.local");
  });

  test("Aussortieren, erneut verarbeiten und einem bestehenden Ticket zuordnen", async ({ page }) => {
    const stamp = Date.now();
    const subject = `Sonderangebot Aussortieren${stamp}`;
    const target = await createTicket(page, { customer: "Alpenblick Pharma Vertrieb GmbH", subject: `E2E Zielticket Zuordnung ${stamp}`, description: "Hierhin gehört die E-Mail." });
    await mail.deliver({ from: { address: `vertrieb${stamp}@gmx.de`, name: "Viktor Vertrieb" }, subject, text: "Nur heute: 20 % auf alle Lizenzen!" });
    const before = (await mailStatus(page)).counts.unassigned;

    await mailNav(page).click();
    await expect(page.getByRole("heading", { name: "E-Mail-Eingang" })).toBeVisible();
    await inboxList(page).getByRole("button", { name: new RegExp(subject) }).click();
    const detail = page.getByRole("region", { name: "Ausgewählte E-Mail" });

    // Öffentliche E-Mail-Domain: lässt sich keinem Kunden hinterlegen – das sagt der Dialog.
    await detail.getByRole("button", { name: "Kunde zuordnen" }).click();
    const customerDialog = page.getByRole("dialog", { name: "E-Mail einem Kunden zuordnen" });
    await pick(page, "Kunde", "Alpenblick Pharma Vertrieb GmbH");
    await expect(customerDialog).toContainText("gmx.de ist die Domain eines öffentlichen E-Mail-Anbieters");
    await expect(customerDialog.getByLabel(/beim Kunden hinterlegen/)).toHaveCount(0);
    await customerDialog.getByRole("button", { name: "Abbrechen" }).click();

    // Aussortieren mit Grund.
    await detail.getByRole("button", { name: "Aussortieren" }).click();
    const ignore = page.getByRole("dialog", { name: "E-Mail aussortieren" });
    await ignore.getByLabel("Grund (optional)").fill("Werbung");
    await ignore.getByRole("button", { name: "Aussortieren" }).click();
    await expect(page.getByText("E-Mail aussortiert")).toBeVisible();
    await expect(inboxList(page).getByRole("button", { name: new RegExp(subject) })).toHaveCount(0);
    expect((await mailStatus(page)).counts.unassigned).toBe(before - 1);

    // Unter „Aussortiert“ steht sie mit dem Grund und lässt sich erneut verarbeiten.
    await page.getByRole("tab", { name: "Aussortiert" }).click();
    const ignored = inboxList(page).getByRole("button", { name: new RegExp(subject) });
    await expect(ignored).toContainText("Von Alex Demo aussortiert: Werbung");
    await ignored.click();
    await detail.getByRole("button", { name: "Erneut verarbeiten" }).click();
    await expect(detail.getByRole("status")).toContainText("steht jetzt unter „Nicht zugeordnet“");

    // Wieder unter „Nicht zugeordnet“: einem bestehenden Ticket zuordnen.
    await page.getByRole("tab", { name: /Nicht zugeordnet/ }).click();
    await inboxList(page).getByRole("button", { name: new RegExp(subject) }).click();
    await detail.getByRole("button", { name: "Bestehendem Ticket zuordnen" }).click();
    const ticketDialog = page.getByRole("dialog", { name: "E-Mail einem Ticket zuordnen" });
    await ticketDialog.getByLabel("Ticket", { exact: true }).fill(`E2E Zielticket Zuordnung ${stamp}`);
    await ticketDialog.getByRole("option").filter({ hasText: `E2E Zielticket Zuordnung ${stamp}` }).click();
    await ticketDialog.getByRole("button", { name: `Ticket #${target} zuordnen` }).click();
    await expect(ticketDialog.getByRole("status")).toContainText(`Die E-Mail gehört jetzt zu Ticket #${target}.`);
    await ticketDialog.getByRole("button", { name: `Ticket #${target} öffnen` }).click();
    await page.waitForURL(new RegExp(`/tickets/${target}$`));
    const message = customerMessage(page, "20 % auf alle Lizenzen");
    await expect(message).toContainText("Kunde · per E-Mail");
    await expect(message).toContainText(`von vertrieb${stamp}@gmx.de`);
  });

  test("Große eingebettete Bilder erscheinen verkleinert; beim Darüberfahren zeigt eine Vorschau sie groß", async ({ page }) => {
    const stamp = Date.now();
    const subject = `Screenshot Fehlermeldung Bild${stamp}`;
    await mail.deliver({
      from: { address: "h.schmitt@baeckerei-schmitt.example", name: "Helga Schmitt" },
      subject,
      html: `<p>Siehe Bildschirmfoto:</p><p><img src="cid:screen1" alt="Bildschirmfoto Kasse"></p><p>Gruß <img src="cid:logo1" alt="Logo Schmitt"></p>`,
      attachments: [
        { name: "image001.png", contentType: "image/png", isInline: true, contentId: "screen1", data: solidPng(1600, 1000) },
        { name: "image002.png", contentType: "image/png", isInline: true, contentId: "logo1", data: solidPng(40, 20, [200, 40, 40]) },
      ],
    });
    const number = await ticketNumberBySubject(page, `Bild${stamp}`);
    await page.goto(`/tickets/${number}`);
    const message = customerMessage(page, "Siehe Bildschirmfoto");
    const screenshot = message.getByRole("img", { name: "Bildschirmfoto Kasse" });
    const logo = message.getByRole("img", { name: "Logo Schmitt" });

    // Der Screenshot ist auf den Rahmen verkleinert (Seitenverhältnis bleibt), das kleine Logo bleibt unverändert.
    await expect(screenshot).toHaveAttribute("data-zoomable", "true");
    const box = (await screenshot.boundingBox())!;
    expect(box.width).toBeLessThan(1600 / 3);
    expect(box.height).toBeLessThanOrEqual(241);
    expect(Math.abs(box.width / box.height - 1.6)).toBeLessThan(0.05);
    await expect(logo).toHaveAttribute("data-zoomable", "false");
    expect((await logo.boundingBox())!.width).toBeCloseTo(40, 0);

    // Darüberfahren zeigt die Vorschau groß, Wegfahren blendet sie wieder aus; das Logo hat keine Vorschau.
    const preview = page.getByTestId("image-preview");
    await expect(preview).toHaveCount(0);
    await screenshot.hover();
    await expect(preview).toBeVisible();
    const large = (await preview.locator("img").boundingBox())!;
    expect(large.width).toBeGreaterThan(box.width * 1.5);
    await page.mouse.move(5, 5);
    await expect(preview).toHaveCount(0);
    await logo.hover();
    await expect(preview).toHaveCount(0);

    // Per Tastatur: Fokus zeigt die Vorschau, Escape schließt sie; Klick öffnet das Bild in einem neuen Tab.
    await screenshot.focus();
    await expect(preview).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(preview).toHaveCount(0);
    const [tab] = await Promise.all([page.context().waitForEvent("page"), screenshot.click()]);
    await tab.waitForLoadState();
    expect(tab.url()).toMatch(/\/api\/v1\/attachments\/[^/?]+\?inline=1$/);
    await tab.close();
  });

  test("Automatische Nachrichten stehen unter „Aussortiert“ – ohne Ticket", async ({ page }) => {
    const stamp = Date.now();
    const subject = `Abwesenheit Automatik${stamp}`;
    await mail.deliver({ from: { address: "lars.nielsen@hansen-elektro.example", name: "Lars Nielsen" }, subject, text: "Ich bin bis Montag nicht im Büro.", headers: { "Auto-Submitted": "auto-replied" } });
    await page.goto("/mail?tab=ignored");
    const row = inboxList(page).getByRole("button", { name: new RegExp(subject) });
    await expect(row).toContainText("Automatisch erzeugte Nachricht");
    await row.click();
    await expect(page.getByRole("region", { name: "Ausgewählte E-Mail" })).toContainText("Es ist kein Ticket entstanden.");
    const res = await page.request.get(`/api/v1/tickets?filter=${encodeURIComponent(JSON.stringify({ q: `Automatik${stamp}` }))}`);
    expect(((await res.json()) as { items: unknown[] }).items).toHaveLength(0);
  });
});

test.describe("E-Mail: Berechtigungen", () => {
  test("Benutzer mit eingeschränktem Kundenumfang: kein Zuordnen fremder E-Mails; der E-Mail-Eingang erscheint nur für eigene fehlgeschlagene Sendungen", async ({ page }) => {
    const stamp = Date.now();
    await login(page, "admin");
    // Eigener Kunde für diesen Test – ohne E-Mails aus anderen Tests.
    const organization = (await (await page.request.post("/api/v1/organizations", { data: { name: `E2E Beschränkt ${stamp} GmbH` } })).json()) as { id: string };
    const contact = (await (await page.request.post(`/api/v1/organizations/${organization.id}/contacts`, { data: { lastName: "Kontakt", email: `kontakt${stamp}@beschraenkt.example` } })).json()) as { id: string };
    const created = await page.request.post("/api/v1/admin/users", { data: { email: `beschraenkt${stamp}@xperteer.example`, name: "Robin Beschränkt", role: "AGENT", restrictedToOrganizations: true, organizationIds: [organization.id] } });
    expect(created.ok()).toBeTruthy();
    await mail.deliver({ from: `fremd${stamp}@unbekannt.example`, subject: `Vertraulich Berechtigung${stamp}`, text: "Nur für Mitarbeiter mit Zugriff auf alle Kunden." });
    expect((await mailStatus(page)).counts.unassigned).toBeGreaterThan(0);
    const unassigned = (await (await page.request.get("/api/v1/mail/inbox")).json()) as { items: { id: string; subject: string }[] };
    const message = unassigned.items.find((m) => m.subject.includes(`Berechtigung${stamp}`))!;

    await login(page, `beschraenkt${stamp}`);
    const status = await mailStatus(page);
    expect(status.canTriage).toBe(false);
    expect(status.counts).toMatchObject({ unassigned: 0, failedInbound: 0, failedOutbound: 0 });
    expect((await page.request.get("/api/v1/mail/inbox")).status()).toBe(403);
    expect((await page.request.get(`/api/v1/mail/messages/${message.id}`)).status()).toBe(404);

    // Bei direktem Aufruf: nur der eigene Ausgang, keine Zuordnungslisten, die fremde E-Mail bleibt verborgen –
    // und in der Navigation gibt es den Eintrag nicht (geprüft, sobald der Zustand geladen ist).
    await page.goto(`/mail?message=${message.id}`);
    await expect(page.getByRole("tab", { name: /Ausgang/ })).toBeVisible();
    await expect(page.getByRole("tab", { name: /Nicht zugeordnet/ })).toHaveCount(0);
    await expect(page.getByText("Diese E-Mail wurde nicht gefunden")).toBeVisible();
    await expect(page.getByText(`Berechtigung${stamp}`)).toHaveCount(0);
    await expect(mailNav(page)).toHaveCount(0);

    // Eine eigene Antwort, deren E-Mail nicht gesendet werden kann: Jetzt erscheint der Eintrag – mit dem Ausgang allein.
    const ticket = (await (await page.request.post("/api/v1/tickets", { data: { subject: `E2E Beschränkt Ausgang ${stamp}`, descriptionHtml: "<p>Anliegen</p>", organizationId: organization.id, contactId: contact.id } })).json()) as { number: number };
    await mail.failNext({ method: "POST", path: "/send$", status: 403, code: "ErrorAccessDenied" });
    const reply = await page.request.post(`/api/v1/tickets/${ticket.number}/comments`, { data: { kind: "PUBLIC_REPLY", bodyHtml: "<p>Antwort des eingeschränkten Benutzers.</p>", email: { send: true, to: [`kontakt${stamp}@beschraenkt.example`] } } });
    expect(reply.status()).toBe(201);
    await mail.flushOutbound();
    await expect.poll(async () => (await mailStatus(page)).counts.failedOutbound).toBe(1);
    await page.goto("/tickets");
    await expect(mailNav(page)).toHaveAccessibleName("E-Mail-Eingang, 1 zu bearbeiten");
    await mailNav(page).click();
    await expect(page.getByRole("tab", { name: /Ausgang/ })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tab", { name: /Nicht zugeordnet/ })).toHaveCount(0);
    await expect(page.getByRole("list", { name: "Ausgehende E-Mails" }).getByRole("button", { name: new RegExp(`E2E Beschränkt Ausgang ${stamp}`) })).toBeVisible();
  });
});
