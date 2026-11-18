import { describe, expect, it } from "vitest";
import { mailColorOf, sanitizeEmailHtml, sanitizeRichText } from "@/lib/html";
import { coloredTexts, hasInlineColoredAnswers, replyCommentHtml } from "./content";

describe("Farbiger Text aus E-Mails", () => {
  it("ordnet Farben einer Farbgruppe zu; Schwarz, Weiß und Grau sind keine Hervorhebung", () => {
    expect(mailColorOf("red")).toBe("red");
    expect(mailColorOf("#FF0000")).toBe("red");
    expect(mailColorOf("#c00")).toBe("red");
    expect(mailColorOf("rgb(0, 112, 192)")).toBe("blue");
    expect(mailColorOf("#1F497D")).toBe("blue"); // Outlooks Antwortfarbe
    expect(mailColorOf("#00B050")).toBe("green");
    expect(mailColorOf("#7030A0")).toBe("purple");
    expect(mailColorOf("#ED7D31")).toBe("orange");
    expect(mailColorOf("rgb(255 0 255 / 50%)")).toBe("pink");
    for (const neutral of ["black", "#000000", "#fff", "windowtext", "#333333", "#7f7f7f", "rgb(250,250,250)", "inherit", "", undefined, "url(x)", "expression(alert(1))", "var(--x)"]) {
      expect(mailColorOf(neutral), String(neutral)).toBeNull();
    }
    expect(mailColorOf("yellow", "highlight")).toBe("yellow");
    expect(mailColorOf("#1F497D", "highlight")).toBeNull();
  });

  it("übernimmt Textfarbe und Textmarker als Farbgruppe – nie das style-Attribut", () => {
    const html = sanitizeEmailHtml(
      `<p style="color:black">Frage 1?<br><span style='font-size:11pt; color:#FF0000; position:fixed'>Antwort in Rot</span></p>` +
        `<p style="margin:0;color:rgb(0,112,192)">blauer Absatz</p><font color="#00B050">grün alt</font>` +
        `<span style="background:yellow">markiert</span><b style="color:#7030A0">fett lila</b>` +
        `<div style="background-color:#ffff00">Layout-Hintergrund</div><a href="https://example.com" style="color:red">Link</a>`,
    );
    expect(html).toContain('<span data-color="red">Antwort in Rot</span>');
    expect(html).toContain('<p data-color="blue">blauer Absatz</p>');
    expect(html).toContain('<span data-color="green">grün alt</span>');
    expect(html).toContain('<span data-highlight="yellow">markiert</span>');
    expect(html).toContain('<b data-color="purple">fett lila</b>');
    expect(html).toContain("<p>Frage 1?");
    expect(html).toContain("<div>Layout-Hintergrund</div>");
    expect(html).not.toMatch(/style=|position|font-size|<font/);
    expect(html).not.toMatch(/<a[^>]*data-color/);
  });

  it("lässt sich nicht für eigene Attribute oder Werte missbrauchen", () => {
    const html = sanitizeEmailHtml(
      `<span data-color="red; x" data-highlight="javascript:alert(1)" style="color:url(javascript:alert(1))">a</span>` +
        `<p data-color="rot" style="color:red;color:expression(alert(1))">b</p><span data-color="blue" data-type="mention" data-id="cmv6puoxe0000mmeo1tkrqyj4">c</span>` +
        `<span style="color:#f00" onclick="x()" class="k">d</span>`,
    );
    expect(html).toBe('<span>a</span><p>b</p><span>c</span><span data-color="red">d</span>');
  });

  it("bleibt bei erneuter Bereinigung erhalten (Portal, Weiterleitung) – nur mit gültigen Werten", () => {
    expect(sanitizeRichText('<p data-color="red">a</p><span data-color="blue" data-highlight="yellow">b</span><span data-color="neon">c</span><p data-color="x" style="color:red">d</p>')).toBe(
      '<p data-color="red">a</p><span data-color="blue" data-highlight="yellow">b</span><span>c</span><p>d</p>',
    );
  });
});

describe("Antworten im zitierten Text", () => {
  const quote = (inner: string) => `<p>siehe unten</p><div><p>Von: Sebastian Jackels</p><p>Hallo Frau Schaaf,</p><p>1. Welcher Monat fehlt?</p>${inner}<p>2. Seit wann?</p><p><strong data-color="blue">Sebastian Jackels</strong></p></div>`;
  const unique = "<p>siehe unten</p>";
  const prior = ["Hallo Frau Schaaf,\n1. Welcher Monat fehlt?\n2. Seit wann?\nSebastian   Jackels"];

  it("findet den Text farbiger Stellen (ohne Links)", () => {
    expect(coloredTexts('<p data-color="red">Der <b>Juni</b> fehlt &amp; Juli</p><a data-color="red">x y</a><span data-color="blue">ok!</span><p>normal</p>')).toEqual(["Der", "fehlt & Juli", "ok!"]);
    expect(coloredTexts("<p>ohne Farbe</p>")).toEqual([]);
  });

  it("zeigt die ganze E-Mail, wenn farbig in das Zitat geschrieben wurde", () => {
    const full = quote('<p><span data-color="red">Der Juni fehlt.</span></p>');
    expect(hasInlineColoredAnswers(full, unique, prior)).toBe(true);
    expect(replyCommentHtml(full, unique, prior)).toBe(full);
  });

  it("bleibt beim neuen Teil, wenn die Farbe nur aus dem bisherigen Verlauf stammt oder schon im neuen Teil steht", () => {
    expect(replyCommentHtml(quote(""), unique, prior)).toBe(unique);
    const colouredReply = '<p data-color="blue">Danke, passt so.</p>';
    expect(replyCommentHtml(colouredReply + quote(""), colouredReply, prior)).toBe(colouredReply);
    expect(replyCommentHtml(quote(""), null, prior)).toBe(quote(""));
    expect(replyCommentHtml(quote(""), "<p> </p>", prior)).toBe(quote(""));
  });
});
