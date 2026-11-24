import { describe, expect, it } from "vitest";
import { addressName } from "./greeting";
import { mailButton, mailDocument, mailFrame, mailLegalFooter, mailParagraph } from "./mail-brand";

describe("Erscheinungsbild der E-Mails", () => {
  it("maskiert Texte und Adressen in den Bausteinen", () => {
    expect(mailParagraph('<script>x</script> & "y"')).toContain("&lt;script&gt;x&lt;/script&gt; &amp; &quot;y&quot;");
    const button = mailButton('https://example.com/?a=1&b="2"', "<b>Öffnen</b>");
    expect(button).toContain('href="https://example.com/?a=1&amp;b=&quot;2&quot;"');
    expect(button).toContain("&lt;b&gt;Öffnen&lt;/b&gt;");
    expect(mailLegalFooter("<i>Hinweis</i>")).toContain("&lt;i&gt;Hinweis&lt;/i&gt;");
  });

  it("setzt Inhalte in den Rahmen: Breite, Kopf, Fuß mit Pflichtangaben", () => {
    const html = mailFrame("<p>Inhalt</p>", { logoAvailable: true, footerNote: "Automatisch gesendet." });
    expect(html).toMatch(/^<table role="presentation"[^>]*width="640"[^>]*max-width:640px/);
    expect(html.indexOf('src="cid:sd-signature-logo"')).toBeLessThan(html.indexOf("<p>Inhalt</p>"));
    expect(html.indexOf("Automatisch gesendet.")).toBeGreaterThan(html.indexOf("<p>Inhalt</p>"));
    expect(html).toContain("Handelsregister: Amtsgericht Mönchengladbach, HRB 23231");
    expect(mailFrame("<p>x</p>", { logoAvailable: false })).not.toContain("<img");
    expect(mailDocument("<p>x</p>")).toMatch(/^<!DOCTYPE html>.*<style>a\{color:#0089d3\}<\/style>.*<body style="[^"]*font-size:11pt[^"]*"><p>x<\/p><\/body><\/html>$/);
  });

  it("nennt den Ansprechpartner mit Anrede, wenn sie bekannt ist", () => {
    expect(addressName({ salutation: "MS", firstName: "Katharina", lastName: "Schaaf" })).toBe("Frau Schaaf");
    expect(addressName({ salutation: "MR", firstName: "Tom", lastName: "Berg" }, "EN")).toBe("Mr Berg");
    expect(addressName({ salutation: null, firstName: "Katharina", lastName: "Schaaf" })).toBe("Katharina Schaaf");
    expect(addressName({ lastName: "Schaaf" })).toBe("Schaaf");
    expect(addressName(null)).toBe("");
  });
});
