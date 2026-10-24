import { describe, expect, it } from "vitest";
import { htmlToText } from "@/lib/html";
import { APPLE_MAIL_DE, APPLE_MAIL_EN, GMAIL_DE, GMAIL_EN, NESTED_FORWARD, OUTLOOK_DESKTOP_DE, OUTLOOK_DESKTOP_EN, OUTLOOK_TEXT_DE, OUTLOOK_WEB_DE, OUTLOOK_WEB_EN } from "../../../tests/support/forwarded-mails";
import { renderMailBody } from "./content";
import { findForwardedMessage, parseForwardedFrom, parseForwardedHtml, parseStoredForwardOrigin } from "./forwarded";
import { buildHeaderMap, verifySenderAuthentication } from "./headers";
import { hasForwardPrefix, stripReplyPrefixes, ticketSubjectFromMail } from "./subject";

const html = (raw: string) => renderMailBody({ html: raw, text: null });
const text = (raw: string) => renderMailBody({ html: null, text: raw });
const parse = (rendered: string) => {
  const parts = parseForwardedHtml(rendered);
  if (!parts) throw new Error("keine Weiterleitung erkannt");
  // Zeilen ohne Leerzeilen dazwischen – die Absätze selbst prüft der Vergleich der Texte.
  const lines = (h: string) => htmlToText(h).replace(/\s*\n\s*/g, "\n");
  return { ...parts, cover: lines(parts.coverHtml), original: lines(parts.originalHtml) };
};

describe("Weiterleitungen erkennen: Kopfblock, Absender, eigener Text und ursprüngliche Nachricht", () => {
  it("Outlook Desktop (deutsch): Absender, Datum, Betreff; eigener Text und Original getrennt", () => {
    const p = parse(html(OUTLOOK_DESKTOP_DE));
    expect(p).toMatchObject({ from: { address: "max.muster@kunde.example", name: "Max Muster" }, sentAt: "Montag, 20. Oktober 2026 10:15", subject: "Lieferschein druckt nicht", explicit: false });
    expect(p.cover).toBe("Hallo zusammen,\nbitte als Ticket aufnehmen – der Kunde hat mich direkt angeschrieben.\nGruß\nSven");
    expect(p.original).toBe("Guten Tag Herr Jackels,\nseit dem Update druckt der Lieferschein nicht mehr.\n[Bild: Logo]");
    // Der Kopfblock selbst steht in keinem der beiden Teile.
    expect(`${p.cover} ${p.original}`).not.toMatch(/Gesendet:|Betreff:|max\.muster@/);
  });

  it("Outlook Desktop (englisch)", () => {
    const p = parse(html(OUTLOOK_DESKTOP_EN));
    expect(p).toMatchObject({ from: { address: "jane.doe@customer.example", name: "Jane Doe" }, sentAt: "Monday, October 20, 2026 10:15 AM", subject: "Printer offline" });
    expect(p.cover).toBe("FYI – please open a ticket.");
    expect(p.original).toBe("Hello,\nour printer is offline since this morning.");
  });

  it("Outlook im Web und neues Outlook (deutsch und englisch), auch „Nachname, Vorname“", () => {
    const de = parse(html(OUTLOOK_WEB_DE));
    expect(de).toMatchObject({ from: { address: "max.muster@kunde.example", name: "Muster, Max" }, sentAt: "Dienstag, 21. Oktober 2026 08:02", subject: "AW: Schnittstelle bricht ab" });
    expect(de.cover).toBe("Bitte übernehmen, danke!");
    expect(de.original).toBe("Hallo,\ndie Schnittstelle bricht mit Fehler 500 ab.");
    const en = parse(html(OUTLOOK_WEB_EN));
    expect(en).toMatchObject({ from: { address: "jane.doe@customer.example" }, subject: "Login fails" });
    expect(en.original).toBe("Hi, login fails.");
  });

  it("Outlook als reiner Text mit „-----Ursprüngliche Nachricht-----“ und „[mailto:…]“", () => {
    const p = parse(text(OUTLOOK_TEXT_DE));
    expect(p).toMatchObject({ from: { address: "max.muster@kunde.example", name: "Max Muster" }, sentAt: "Montag, 20. Oktober 2026 10:15", subject: "Lieferschein druckt nicht", explicit: false });
    expect(p.cover).toBe("Bitte anlegen.\nViele Grüße\nSven");
    expect(p.original).toBe("Guten Tag,\nder Lieferschein druckt nicht.\nGruß Max");
  });

  it("Gmail (englisch und deutsch) mit eindeutiger Weiterleitungszeile", () => {
    const en = parse(html(GMAIL_EN));
    expect(en).toMatchObject({ from: { address: "jane.doe@customer.example", name: "Jane Doe" }, sentAt: "Mon, 20 Oct 2026 at 10:15", subject: "Printer offline", explicit: true });
    expect(en.cover).toBe("Can you take this one?");
    expect(en.originalHtml).toBe("<div>Hello,<div>the printer is offline.</div></div>");
    const de = parse(html(GMAIL_DE));
    expect(de).toMatchObject({ from: { address: "max.muster@kunde.example", name: "Max Muster" }, subject: "Lieferschein druckt nicht", explicit: true });
    expect(de.cover).toBe("");
  });

  it("Apple Mail (deutsch und englisch): „Anfang der weitergeleiteten Nachricht“ bzw. „Begin forwarded message“", () => {
    const de = parse(html(APPLE_MAIL_DE));
    expect(de).toMatchObject({ from: { address: "max.muster@kunde.example", name: "Max Muster" }, sentAt: "20. Oktober 2026 um 10:15:00 MESZ", subject: "Lieferschein druckt nicht", explicit: true });
    expect(de.cover).toBe("Zur Info.");
    expect(de.original).toBe("Guten Tag,\nder Lieferschein druckt nicht.");
    const en = parse(html(APPLE_MAIL_EN));
    expect(en).toMatchObject({ from: { address: "jane.doe@customer.example", name: "Doe, Jane" }, subject: "Printer offline", explicit: true });
    expect(en.original).toBe("Hello, the printer is offline.");
  });

  it("verschachtelte Weiterleitungen: der äußerste Kopfblock zählt, der innere bleibt Teil der ursprünglichen Nachricht", () => {
    const p = parse(html(NESTED_FORWARD));
    expect(p.from?.address).toBe("erika@kunde.example");
    expect(p.subject).toBe("WG: Lieferschein druckt nicht");
    expect(p.original).toContain("Hallo Sven, siehe unten");
    expect(p.original).toContain("max.muster@kunde.example");
    expect(p.original).toContain("Der Lieferschein druckt nicht.");
  });

  it("erkennt keine Weiterleitung ohne Kopfblock oder mit unvollständigem Kopfblock", () => {
    expect(parseForwardedHtml(html("<p>Hallo,</p><p>der Drucker ist kaputt.</p>"))).toBeNull();
    // „Von:“ im Fließtext, ohne Datum oder Betreff darunter
    expect(parseForwardedHtml(html("<p>Von: unserer Seite gibt es keine Einwände.</p><p>Gruß</p>"))).toBeNull();
    // Trennzeile ohne Kopfzeilen
    expect(parseForwardedHtml(text("Text\n\n-----Original Message-----\nirgendwas\n\nmehr"))).toBeNull();
    // Kopfzeilen ohne „Von:“
    expect(parseForwardedHtml(text("---------- Forwarded message ---------\nDate: heute\nSubject: x\n\nText"))).toBeNull();
    expect(parseForwardedHtml("")).toBeNull();
  });

  it("verträgt fehlerhafte Angaben: Name ohne Adresse, ungültige Adresse, Steuerzeichen, überlange Werte", () => {
    const nameOnly = parse(html("<p><b>Von:</b> Max Muster<br><b>Gesendet:</b> heute<br><b>Betreff:</b> x</p><p>Text</p>"));
    expect(nameOnly.from).toBeNull();
    expect(nameOnly.fromText).toBe("Max Muster");
    expect(parse(html("<p><b>Von:</b> Max &lt;max@@kunde&gt;<br><b>Betreff:</b> x</p><p>Text</p>")).from).toBeNull();
    const long = parse(text(`---------- Forwarded message ---------\nFrom: ${"A".repeat(1500)} <a@b.example>\nDate: ${"1".repeat(500)}\nSubject: ${"S".repeat(800)}\n\nText`));
    expect(long.from?.address).toBe("a@b.example");
    expect(long.from!.name!.length).toBeLessThanOrEqual(200);
    expect(long.sentAt!.length).toBeLessThanOrEqual(120);
    expect(long.subject!.length).toBeLessThanOrEqual(500);
    // Unvollständiges oder tief verschachteltes HTML bringt die Erkennung nicht aus dem Tritt.
    expect(() => parseForwardedHtml(html(`${"<div>".repeat(3000)}<p>Von: x@y.example<br>Betreff: y</p>`))).not.toThrow();
    expect(parseForwardedHtml(html("<p><b>Von:</b> a@b.example<br><b>Betreff:</b> <script>alert(1)</script>x"))?.subject).toBe("x");
  });

  it("liest Absenderzeilen in den üblichen Schreibweisen", () => {
    expect(parseForwardedFrom("Max Muster <Max.Muster@Kunde.example>")).toEqual({ address: "max.muster@kunde.example", name: "Max Muster" });
    expect(parseForwardedFrom("Max Muster [mailto:max@kunde.example]")).toEqual({ address: "max@kunde.example", name: "Max Muster" });
    expect(parseForwardedFrom('"Muster, Max" <max@kunde.example>')).toEqual({ address: "max@kunde.example", name: "Muster, Max" });
    expect(parseForwardedFrom("max@kunde.example")).toEqual({ address: "max@kunde.example", name: null });
    expect(parseForwardedFrom("<max@kunde.example>")).toEqual({ address: "max@kunde.example", name: null });
    expect(parseForwardedFrom("Max Muster")).toBeNull();
    expect(parseForwardedFrom("Max <max@localhost>")).toBeNull();
  });

  it("verlangt eine Weiterleitung: Präfix im Betreff oder eindeutige Trennzeile – ein zitierter Verlauf unter einer Antwort zählt nicht", () => {
    expect(findForwardedMessage(html(OUTLOOK_DESKTOP_DE), "WG: Lieferschein druckt nicht")).not.toBeNull();
    expect(findForwardedMessage(html(OUTLOOK_DESKTOP_DE), "AW: Lieferschein druckt nicht")).toBeNull();
    expect(findForwardedMessage(html(OUTLOOK_DESKTOP_DE), "Lieferschein")).toBeNull();
    expect(findForwardedMessage(html(GMAIL_EN), "Printer offline")).not.toBeNull();
    expect(findForwardedMessage(html(APPLE_MAIL_DE), "Lieferschein")).not.toBeNull();
    expect(findForwardedMessage(html("<p>Hallo</p>"), "WG: Hallo")).toBeNull();
  });
});

describe("Weiterleitungspräfixe im Betreff", () => {
  it("erkennt das äußerste Präfix", () => {
    for (const subject of ["WG: x", "Fwd: x", "FW: x", "fwd : x", "TR: x", "WTR: x", "Weitergeleitet: x", "WG[2]: x", "[SD-12] WG: x", "[EXTERN] Fwd: x", "WG: AW: x"]) expect(hasForwardPrefix(subject), subject).toBe(true);
    for (const subject of ["AW: WG: x", "RE: Fwd: x", "Wgx: y", "Fwdx", "", "Weiterleitung an SAP"]) expect(hasForwardPrefix(subject), subject).toBe(false);
  });
  it("entfernt „Weitergeleitet:“ wie die übrigen Präfixe", () => {
    expect(stripReplyPrefixes("Weitergeleitet: WG: Druck")).toBe("Druck");
    expect(ticketSubjectFromMail("WG: AW: Lieferschein druckt nicht", "SD")).toBe("Lieferschein druckt nicht");
  });
});

describe("Absenderprüfung (Exchange Online)", () => {
  const headers = (list: [string, string][]) => buildHeaderMap(list.map(([name, value]) => ({ name, value })));
  it("bestätigt im Mandanten angemeldet gesendete E-Mails", () => {
    expect(verifySenderAuthentication(headers([["X-MS-Exchange-Organization-AuthAs", "Internal"], ["X-MS-Exchange-Organization-AuthSource", "AM0PR01MB1234.eurprd01.prod.exchangelabs.com"]]), "sven@xperteer.example")).toMatchObject({ verified: true, method: "intern" });
  });
  it("bestätigt bestandene DMARC-Prüfung für genau die Absenderdomain", () => {
    const pass = "spf=pass (sender IP is 1.2.3.4) smtp.mailfrom=xperteer.example; dkim=pass (signature was verified) header.d=xperteer.example;dmarc=pass action=none header.from=xperteer.example;compauth=pass reason=100";
    expect(verifySenderAuthentication(headers([["Authentication-Results", pass], ["X-MS-Exchange-Organization-AuthAs", "Anonymous"]]), "sven@xperteer.example")).toMatchObject({ verified: true, method: "dmarc" });
    // andere Domain im Befund
    expect(verifySenderAuthentication(headers([["Authentication-Results", pass]]), "sven@other.example").verified).toBe(false);
  });
  it("lehnt gefälschte Absender ab – auch mit selbst mitgeschickter „dmarc=pass“-Zeile", () => {
    const fail = "spf=fail smtp.mailfrom=evil.example; dkim=none (message not signed) header.d=none;dmarc=fail action=quarantine header.from=xperteer.example;compauth=fail reason=000";
    const forged = "spf=pass; dmarc=pass action=none header.from=xperteer.example";
    const spoofed = verifySenderAuthentication(headers([["Authentication-Results", fail], ["Authentication-Results", forged], ["X-MS-Exchange-Organization-AuthAs", "Anonymous"]]), "sven@xperteer.example");
    expect(spoofed).toMatchObject({ verified: false, method: null });
    expect(spoofed.detail).toMatch(/von außerhalb des Mandanten.*dmarc=fail/);
    // Reihenfolge egal
    expect(verifySenderAuthentication(headers([["Authentication-Results", forged], ["Authentication-Results", fail]]), "sven@xperteer.example").verified).toBe(false);
    // „Internal“ neben „Anonymous“ (nachgemachte Kopfzeile) genügt nicht
    expect(verifySenderAuthentication(headers([["X-MS-Exchange-Organization-AuthAs", "Internal"], ["X-MS-Exchange-Organization-AuthAs", "Anonymous"]]), "sven@xperteer.example").verified).toBe(false);
    // ohne DMARC-Eintrag der Domain
    expect(verifySenderAuthentication(headers([["Authentication-Results", "spf=pass; dmarc=none action=none header.from=xperteer.example"]]), "sven@xperteer.example").verified).toBe(false);
    expect(verifySenderAuthentication(headers([["Authentication-Results", "dmarc=pass header.from=xperteer.example; compauth=fail reason=601"]]), "sven@xperteer.example").verified).toBe(false);
    expect(verifySenderAuthentication(headers([]), "sven@xperteer.example")).toMatchObject({ verified: false, detail: expect.stringMatching(/keine Angaben/) });
  });
});

describe("Gespeicherte Angaben zur Weiterleitung", () => {
  it("liest defensiv zurück", () => {
    expect(parseStoredForwardOrigin(null)).toBeNull();
    expect(parseStoredForwardOrigin({ staff: { id: 1 } })).toBeNull();
    expect(parseStoredForwardOrigin({ staff: { id: "u", name: "Sven", email: "s@x.de" }, from: { address: "UNGÜLTIG" }, verified: "ja" })).toMatchObject({ from: null, verified: false, fromText: "" });
    expect(parseStoredForwardOrigin({ staff: { id: "u", name: "Sven", email: "s@x.de" }, from: { address: "Max@Kunde.example", name: "Max" }, sentAt: "heute", subject: "x", verified: true, verification: "ok", fromText: "Max" })).toEqual({
      staff: { id: "u", name: "Sven", email: "s@x.de" },
      from: { address: "max@kunde.example", name: "Max" },
      fromText: "Max",
      sentAt: "heute",
      subject: "x",
      verified: true,
      verification: "ok",
    });
  });
});
