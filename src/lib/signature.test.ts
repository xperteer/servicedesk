import { describe, expect, it } from "vitest";
import { anchorOffset, confirmAnchor, confirmMarker, splitSignature } from "./signature";
import { sanitizeEmailHtml } from "./html";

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

describe("gelerntes Signatur-Muster", () => {
  it("klappt nach der gelernten Grußformel ein, auch über die Heuristik-Grenzen hinaus", () => {
    const long = "Hinweis zur Vertraulichkeit. ".repeat(120);
    const html = `<p>Danke.</p><p>Freundliche Grüße aus Hamburg</p><p>Erika</p><p>${long}</p>`;
    const split = splitSignature(html, "Freundliche Grüße aus Hamburg")!;
    expect(split.main).toBe("<p>Danke.</p><p>Freundliche Grüße aus Hamburg</p>");
    expect(split.signature).toContain("Erika");
  });

  it("fällt auf die Heuristik zurück, wenn das Muster nicht vorkommt", () => {
    const html = "<p>Bitte prüfen.</p><p>Mit freundlichen Grüßen</p><p>Erika</p>";
    expect(splitSignature(html, "Ganz anderer Text")!.signature).toBe("<p>Erika</p>");
  });

  it("erkennt den Trenner als Muster", () => {
    const split = splitSignature("<p>Text</p><p>--</p><p>Sig</p>", "--")!;
    expect(split.main).toBe("<p>Text</p>");
  });

  it("bestätigt einen Vorschlag nur, wenn er in den meisten Nachrichten vorkommt", () => {
    const a = "<p>x</p><p>Mit freundlichen Grüßen</p><p>A</p>";
    const b = "<p>y</p><p>Mit freundlichen Grüßen</p><p>B</p>";
    const c = "<p>z</p><p>Ohne Gruß</p>";
    expect(confirmMarker("Mit freundlichen Grüßen", [a, b, c])).toBe("Mit freundlichen Grüßen");
    expect(confirmMarker("Mit freundlichen Grüßen", [a, c, c])).toBeNull();
    expect(confirmMarker("Ein\nZeile", [a, b, a])).toBeNull();
    expect(confirmMarker("Mit freundlichen Grüßen", [a])).toBe("Mit freundlichen Grüßen");
    expect(confirmMarker("Mit freundlichen Grüßen", [c])).toBeNull();
    expect(confirmMarker(null, [a, b, a])).toBeNull();
  });
});

describe("Firmen-Anker ohne Grußformel", () => {
  const mail = (body: string, name: string) =>
    `<p>${body}</p><p></p><p>Foto</p><p><b>${name}</b></p><p>Assistenz der Geschäftsführung, Buchhaltung</p><p>Bodenjäger GmbH &amp; Co. KG</p><p>Neckarstraße 9, 41836 Hückelhoven</p><p>Bitte denken Sie an die Umwelt.</p>`;
  const samples = [mail("Beide Kosten werden auf 4964 gebucht.", "Beate Küppers"), mail("Bitte prüfen.", "Max Muster")];

  it("erkennt die Firmen-Zeile als Anker in mehreren Nachrichten", () => {
    expect(confirmAnchor("Bodenjäger GmbH & Co. KG", samples)).toBe("Bodenjäger GmbH & Co. KG");
    expect(confirmAnchor("Ganz anderer Text", samples)).toBeNull();
    expect(confirmAnchor("GmbH", samples)).toBeNull();
  });

  it("klappt Signatur (Foto, Name, Firma …) ab der Leerzeile vor dem Anker ein", () => {
    const split = splitSignature(samples[0]!, { anchor: "Bodenjäger GmbH & Co. KG" })!;
    expect(split.main).toBe("<p>Beide Kosten werden auf 4964 gebucht.</p><p></p>");
    expect(split.signature.startsWith("<p>Foto</p>")).toBe(true);
    expect(split.signature).toContain("Bitte denken Sie an die Umwelt.");
  });

  it("klappt ab der ersten Fundstelle des Ankers ein, auch wenn die Fußzeile ihn wiederholt", () => {
    const split = splitSignature(samples[0]!, { anchor: "Bodenjäger GmbH & Co. KG" })!;
    expect(split.signature).toContain("Beate Küppers");
    expect(split.signature).toContain("Bitte denken Sie an die Umwelt.");
  });

  it("ohne Anker bleibt es bei der Heuristik", () => {
    expect(splitSignature(samples[0]!, { anchor: null })).toBeNull();
  });
});

describe("Bodenjäger: Signatur in einer Tabelle mit Leerzeile vor der Firmenzeile", () => {
  const raw = `<div><p>Hallo Herr Jackels, das sind die beiden Kreditoren.</p><p>&nbsp;</p><p>70164 Kreditor Trello</p><p>Beide Kosten werden auf das sachkonto 4964 gebucht , im Reverse charge E13 Steuerschlüssel</p><p>&nbsp;</p>
<table><tr><td><p><img src="cid:image001.png" alt="Foto"></p></td><td><p><b>Beate Küppers</b></p><p>Assistenz der Geschäftsführung,&nbsp; Buchhaltung</p><p>&nbsp;</p><p><b>Bodenjäger GmbH &amp; Co. KG</b></p><p>02433938884</p><p>Neckarstraße 9, 41836 Hückelhoven</p></td></tr></table>
<p>&nbsp;</p><p>Bitte denken Sie an Ihre Verantwortung gegenüber der Umwelt. Bevor Sie diese E-Mail ausdrucken, fragen Sie sich, ob Sie wirklich eine Papierkopie benötigen.</p><p>Bodenjäger GmbH &amp; Co. KG | Geschäftsführer: Dominik Jäger | Amtsgericht Mönchengladbach HRA 10101</p></div>`;
  const html = sanitizeEmailHtml(raw);
  const anchor = "Bodenjäger GmbH & Co. KG";

  it("lernt den Abstand Foto → Firmenzeile (Leerzeilen zählen nicht)", () => {
    expect(anchorOffset(html, anchor, "[Bild: Foto]")).toBe(3);
    expect(anchorOffset(html, anchor, "Gibt es nicht")).toBeNull();
  });

  it("klappt Foto, Name, Funktion und alles darunter ein; der Nachrichtentext bleibt", () => {
    const split = splitSignature(html, { anchor, anchorOffset: 3 })!;
    expect(split.main).toContain("Steuerschlüssel");
    expect(split.main).not.toContain("Beate Küppers");
    expect(split.signature).toContain("[Bild: Foto]");
    expect(split.signature).toContain("Beate Küppers");
    expect(split.signature).toContain("Amtsgericht");
  });

  it("ohne gelernten Abstand: auch über eine Leerzeile im Signaturblock hinweg, ohne Nachrichtentext", () => {
    const split = splitSignature(html, { anchor })!;
    expect(split.main).toContain("Steuerschlüssel");
    expect(split.signature).toContain("[Bild: Foto]");
    expect(split.signature).toContain("Beate Küppers");
  });

  it("klappt nie einen ganzen Satz ein, auch wenn der Abstand zu groß wäre", () => {
    const split = splitSignature(html, { anchor, anchorOffset: 10 })!;
    expect(split.main).toContain("Steuerschlüssel");
  });
});

describe("Bodenjäger: Geschäftsführer mit Grußformel, Firma in der Funktionszeile", () => {
  const html = sanitizeEmailHtml(
    `<div><p>Punkt 6.</p><p>&nbsp;</p><p>&nbsp;</p><p>Mit freundlichen Grüßen</p><p>&nbsp;</p><p>&nbsp;</p>
<table><tr><td><p><img src="cid:a" alt="Foto"></p></td><td><p><b>Dominik Jäger</b></p><p>Geschäftsführer,&nbsp; Bodenjäger GmbH &amp; Co. KG</p><p>02433938884</p><p>Neckarstraße 9, 41836 Hückelhoven</p></td></tr></table><p>YouTube</p></div>`,
  );
  const anchor = "Bodenjäger GmbH & Co. KG";

  for (const rule of [{ anchor, anchorOffset: 3 }, { anchor }, null]) {
    it(`Gruß bleibt sichtbar, Foto und Name sind eingeklappt (${rule ? JSON.stringify(rule) : "ohne Muster"})`, () => {
      const split = splitSignature(html, rule)!;
      expect(split.main).toContain("Mit freundlichen Grüßen");
      expect(split.main).not.toContain("Dominik Jäger");
      expect(split.signature).toContain("Dominik Jäger");
      expect(split.signature).toContain("Hückelhoven");
    });
  }
});

describe("Signatur als HTML-Tabelle (ohne gelerntes Muster)", () => {
  const body = "<p>Hallo Herr Jackels,</p><p>Beide Kosten werden auf das sachkonto 4964 gebucht , im Reverse charge E13 Steuerschlüssel</p><p>&nbsp;</p>";
  const signatureTable =
    '<table><tr><td><p><img src="cid:a" alt="Foto"></p></td><td><p><b>Beate Küppers</b></p><p>Assistenz der Geschäftsführung</p><p>&nbsp;</p><p><b>Bodenjäger GmbH &amp; Co. KG</b></p><p>02433938884</p><p><a href="https://www.bodenjaeger.de">www.bodenjaeger.de</a></p><p>Neckarstraße 9, 41836 Hückelhoven</p></td></tr></table>';

  it("erkennt die Tabelle mit Foto, Firma, Telefon und Website als Signatur", () => {
    const split = splitSignature(sanitizeEmailHtml(`<div>${body}${signatureTable}<p>Bitte denken Sie an die Umwelt.</p></div>`))!;
    expect(split.main).toContain("Steuerschlüssel");
    expect(split.main).not.toContain("Beate Küppers");
    expect(split.signature.startsWith("<table>")).toBe(true);
    expect(split.signature).toContain("Bitte denken Sie an die Umwelt.");
  });

  it("lässt Datentabellen im Nachrichtentext stehen", () => {
    const data = "<table><tr><td>70165</td><td>Kreditor Vercel</td></tr><tr><td>70164</td><td>Kreditor Trello</td></tr></table>";
    expect(splitSignature(sanitizeEmailHtml(`<div>${body}${data}</div>`))).toBeNull();
  });

  it("ignoriert eine Tabelle ganz am Anfang (z. B. Newsletter-Layout)", () => {
    expect(splitSignature(sanitizeEmailHtml(`<div>${signatureTable}</div>`))).toBeNull();
  });

  it("mit gelerntem Anker beginnt die Signatur am Tabellenanfang", () => {
    const html = sanitizeEmailHtml(`<div>${body}${signatureTable}</div>`);
    const split = splitSignature(html, { anchor: "Bodenjäger GmbH & Co. KG" })!;
    expect(split.signature.startsWith("<table>")).toBe(true);
  });
});
