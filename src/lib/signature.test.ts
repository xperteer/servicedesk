import { describe, expect, it } from "vitest";
import { splitSignature } from "./signature";

describe("splitSignature", () => {
  it("klappt Signatur nach dem Signaturtrenner „-- “ ein", () => {
    const html = "<p>Bitte prüfen.</p><p>--</p><p>Max Mustermann<br>Tel. 0123</p>";
    const split = splitSignature(html)!;
    expect(split.main).toBe("<p>Bitte prüfen.</p>");
    expect(split.signature).toContain("Max Mustermann");
    expect(split.rest).toBe("");
  });

  it("lässt die Grußformel sichtbar und klappt den Rest danach ein", () => {
    const html = "<p>Danke für die Hilfe.</p><p>Mit freundlichen Grüßen</p><p>Erika Beispiel</p><p>Beispiel GmbH</p>";
    const split = splitSignature(html)!;
    expect(split.main).toBe("<p>Danke für die Hilfe.</p><p>Mit freundlichen Grüßen</p>");
    expect(split.signature).toBe("<p>Erika Beispiel</p><p>Beispiel GmbH</p>");
  });

  it("lässt zitierte Vorgänger-E-Mails sichtbar", () => {
    const html = "<p>Ok.</p><p>Viele Grüße</p><p>Anna</p><blockquote><p>alter Text</p></blockquote>";
    const split = splitSignature(html)!;
    expect(split.signature).toBe("<p>Anna</p>");
    expect(split.rest).toBe("<blockquote><p>alter Text</p></blockquote>");
  });

  it("erkennt keine Signatur, wenn keine Grenze vorhanden ist", () => {
    expect(splitSignature("<p>Mein Drucker druckt nicht.</p>")).toBeNull();
  });

  it("klappt einen langen Firmen-Disclaimer trotzdem ein", () => {
    const disclaimer = "Diese E-Mail ist vertraulich. ".repeat(30);
    const split = splitSignature(`<p>Hallo</p><p>Mit freundlichen Grüßen</p><p>Erika</p><p>${disclaimer}</p>`)!;
    expect(split.signature).toContain("vertraulich");
  });

  it("klappt einen unendlich langen Abschnitt nach einer Grußformel nicht ein", () => {
    const long = "x ".repeat(1500);
    expect(splitSignature(`<p>Hallo</p><p>Mit freundlichen Grüßen</p><p>${long}</p>`)).toBeNull();
  });

  it("erkennt Gruß und Name im selben Absatz", () => {
    const split = splitSignature("<p>Danke.</p><p>Mit freundlichen Grüßen Erika Beispiel</p><p>Beispiel GmbH</p>")!;
    expect(split.main).toBe("<p>Danke.</p>");
    expect(split.signature).toContain("Beispiel GmbH");
  });

  it("verliert keinen Text beim Zerlegen", () => {
    const html = "<div>Hallo&nbsp;Team</div><div>--</div><div>Sig</div><blockquote>Zitat</blockquote>";
    const split = splitSignature(html)!;
    expect(split.main + split.signature + split.rest).toBe(html);
  });
});
