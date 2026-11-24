import { describe, expect, it } from "vitest";
import { sanitizeRichText, replaceInlineImages } from "@/lib/html";
import { fillSignaturePlaceholders, SIGNATURE_LOGO_MARKER } from "@/lib/signature-placeholders";
import { BRAND_HEADER_MARKER, SIGNATURE_END, SIGNATURE_LOGO_CID, SIGNATURE_START, styleMailSignatures, withBrandHeader } from "./signature-style";

const TEMPLATE =
  "<p>Mit freundlichen Grüßen</p><p><strong>{{agent.name}}</strong><br>{{agent.title}} | xperteer GmbH</p><p>{{logo}}</p>" +
  '<p>Am Sportplatz 24, 41844 Wegberg<br>{{agent.contact}}<br><a href="https://www.xperteer.com">www.xperteer.com</a></p><p>---</p>' +
  "<p>xperteer GmbH | Sitz: Wegberg</p><p><strong>Rechtlicher Hinweis:</strong> vertraulich</p>";

const full = { name: "Sebastian Jackels", email: "s.jackels@example.com", jobTitle: "Geschäftsführer", phone: "+49 2434 8003718", mobile: "+49 160 96442988" };

/** Wie beim Senden: Platzhalter einsetzen, bereinigen, als markierten Block unter die Antwort setzen. */
const stored = (agent: Parameters<typeof fillSignaturePlaceholders>[1], template = TEMPLATE) =>
  sanitizeRichText(`<p>Hallo Frau Schaaf,</p><p>erledigt.</p><br><div>${SIGNATURE_START}${replaceInlineImages(fillSignaturePlaceholders(template, agent))}${SIGNATURE_END}</div>`);

describe("Platzhalter der Signatur", () => {
  it("setzt Name, Position und die Kontaktzeile mit wählbaren Nummern ein", () => {
    const html = fillSignaturePlaceholders(TEMPLATE, full);
    expect(html).toContain("<strong>Sebastian Jackels</strong><br>Geschäftsführer | xperteer GmbH");
    expect(html).toContain('T <a href="tel:+4924348003718">+49 2434 8003718</a> | M <a href="tel:+4916096442988">+49 160 96442988</a> | <a href="mailto:s.jackels@example.com">s.jackels@example.com</a>');
    expect(html).toContain(`<p>${SIGNATURE_LOGO_MARKER}</p>`);
    expect(html).not.toContain("{{");
  });

  it("lässt fehlende Angaben ohne Lücke weg", () => {
    const html = fillSignaturePlaceholders(TEMPLATE, { name: "Mia Muster", email: "mia@example.com" });
    expect(html).toContain("<strong>Mia Muster</strong><br>xperteer GmbH</p>");
    expect(html).toContain('Wegberg<br><a href="mailto:mia@example.com">mia@example.com</a><br>');
    expect(fillSignaturePlaceholders("<p>Tel. {{agent.phone}} · Mobil {{agent.mobile}}</p><p>{{agent.title}}</p><p>x<br>{{agent.mobile}}</p>", { name: "A", email: "a@example.com", phone: "02434 1" })).toBe(
      '<p>Tel. <a href="tel:024341">02434 1</a> · Mobil </p><p>x</p>',
    );
  });

  it("maskiert Werte – ein Name oder eine Nummer kann kein Markup einschleusen", () => {
    const html = fillSignaturePlaceholders("<p>{{agent.name}} {{agent.title}} {{agent.phone}} {{agent.contact}}</p>", {
      name: "<img src=x onerror=alert(1)>",
      email: 'a"><script>x</script>@example.com',
      jobTitle: "<b>Chef</b>",
      phone: '+49 1"><script>alert(1)</script>23456',
    });
    expect(html).not.toMatch(/<img|<script|<b>/);
    expect(replaceInlineImages(html)).not.toMatch(/<script|<img/);
  });
});

describe("Gestaltung der Signatur beim Versand", () => {
  it("die Markierungen überstehen die Bereinigung und sind im gespeicherten Inhalt unsichtbar", () => {
    const html = stored(full);
    expect(html).toContain(SIGNATURE_START);
    expect(html).toContain(SIGNATURE_END);
    expect(html).toContain(SIGNATURE_LOGO_MARKER);
    expect(html).not.toContain("style=");
    // Fremde data-type-Werte und weitere Attribute bleiben wie bisher draußen.
    expect(sanitizeRichText('<span data-type="x" onclick="a()">a</span><span data-type="sd-logo" style="x" data-id="1">b</span>')).toBe('<span>a</span><span data-type="sd-logo">b</span>');
  });

  it("gibt der Signatur Schrift, Farben, Logo und die kleine Fußzeile – der Text der Antwort bleibt unberührt", () => {
    const { html, usesLogo } = styleMailSignatures(stored(full), { logoAvailable: true });
    expect(usesLogo).toBe(true);
    expect(html.startsWith("<p>Hallo Frau Schaaf,</p><p>erledigt.</p>")).toBe(true);
    expect(html).toContain(`<img src="cid:${SIGNATURE_LOGO_CID}"`);
    expect(html).toMatch(/<strong style="color:#2f3a81;font-weight:700">Sebastian Jackels<\/strong>/);
    expect(html).toMatch(/<a href="tel:\+4924348003718" style="color:#0089d3;text-decoration:none">/);
    expect(html).toMatch(/font-size:8pt[^"]*">xperteer GmbH \| Sitz: Wegberg/);
    expect(html).not.toContain("---");
    expect(html).not.toContain("data-type");
    expect(html.indexOf("Rechtlicher Hinweis")).toBeGreaterThan(html.indexOf("background-color:#0089d3"));
  });

  it("ohne Logo-Datei oder ohne Platzhalter erscheint kein Bild", () => {
    const noFile = styleMailSignatures(stored(full), { logoAvailable: false });
    expect(noFile.usesLogo).toBe(false);
    expect(noFile.html).not.toContain("<img");
    expect(noFile.html).not.toContain("data-type");
    const noPlaceholder = styleMailSignatures(stored(full, "<p>Gruß<br>{{agent.name}}</p>"), { logoAvailable: true });
    expect(noPlaceholder.usesLogo).toBe(false);
    expect(noPlaceholder.html).toContain("Sebastian Jackels");
    expect(noPlaceholder.html).not.toContain("background-color:#0089d3");
  });

  it("lässt Inhalte ohne Signatur unverändert und gestaltet in Weiterleitungen jede Signatur", () => {
    const plain = "<p>Hallo</p><blockquote>Zitat</blockquote>";
    expect(styleMailSignatures(plain, { logoAvailable: true })).toEqual({ html: plain, usesLogo: false });
    const twice = styleMailSignatures(`${stored(full)}<blockquote>${stored({ name: "Mia Muster", email: "mia@example.com" })}</blockquote>`, { logoAvailable: true });
    expect(twice.html.match(/<img /g)).toHaveLength(2);
    expect(twice.html).toContain("Mia Muster");
    expect(twice.html).not.toContain("data-type");
  });

  it("übernimmt aus dem Inhalt keine Stile, Skripte oder fremden Bilder", () => {
    const hostile = `<p>a</p><div>${SIGNATURE_START}<p style="position:fixed">x<img src="https://boese.example/p.png"><script>alert(1)</script><a href="javascript:alert(1)" onclick="x()">l</a></p>${SIGNATURE_END}</div>`;
    const { html } = styleMailSignatures(hostile, { logoAvailable: true });
    expect(html).not.toMatch(/position:fixed|boese\.example|<script|javascript:|onclick/);
  });

  it("stellt automatischen E-Mails den Kopf mit Logo und „ServiceDesk“ voran – nur am Anfang, nie in Zitaten", () => {
    const body = sanitizeRichText(withBrandHeader("<p>Guten Tag,</p><p>wir haben Ihr Anliegen aufgenommen.</p>"));
    expect(body.startsWith(BRAND_HEADER_MARKER)).toBe(true);
    expect(withBrandHeader(body)).toBe(body);
    const { html, usesLogo } = styleMailSignatures(body, { logoAvailable: true });
    expect(usesLogo).toBe(true);
    expect(html).toMatch(/^<table role="presentation"[^>]*>.*<img src="cid:sd-signature-logo" alt="xperteer"[^>]*>.*>ServiceDesk<\/span>.*<\/table><p>Guten Tag,<\/p>/);
    expect(html).not.toContain("data-type");
    // Gemeinsamer Rahmen: feste Breite und der Fuß mit den Pflichtangaben.
    expect(html).toMatch(/^<table role="presentation"[^>]*width="640"/);
    expect(html).toMatch(/wir haben Ihr Anliegen aufgenommen\.<\/p><table[^>]*>.*xperteer GmbH \| Am Sportplatz 24.*HRB 23231.*<\/table><\/td><\/tr><\/table>$/);

    const noFile = styleMailSignatures(body, { logoAvailable: false });
    expect(noFile.usesLogo).toBe(false);
    expect(noFile.html).toContain(">XPERTEER</span>");
    expect(noFile.html).not.toContain("<img");

    const quoted = styleMailSignatures(`<p>Antwort</p><blockquote>${body}</blockquote>`, { logoAvailable: true });
    expect(quoted).toEqual({ html: "<p>Antwort</p><blockquote><p>Guten Tag,</p><p>wir haben Ihr Anliegen aufgenommen.</p></blockquote>", usesLogo: false });
  });
});
