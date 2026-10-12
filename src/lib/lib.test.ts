import { describe, expect, it } from "vitest";
import { formatClock, formatDue, formatMinutes, initials, parseDuration, parseMoneyToCents } from "./format";
import { htmlToText, isEmptyHtml, sanitizeRichText, textToHtml } from "./html";

describe("sanitizeRichText", () => {
  it("entfernt Skripte, Event-Handler, Styles und gefährliche Protokolle", () => {
    const dirty = `<p onclick="x()">Hallo <b>Welt</b></p><script>alert(1)</script><style>p{}</style><img src=x onerror=alert(1)><iframe src="https://boese.example"></iframe><a href="javascript:alert(1)">a</a><a href="data:text/html,x">b</a>`;
    const clean = sanitizeRichText(dirty);
    expect(clean).toContain("<p>Hallo <b>Welt</b></p>");
    expect(clean).not.toMatch(/script|onclick|onerror|<img|<iframe|<style|javascript:|data:/i);
  });
  it("erhält Formatierung und sichert Links ab", () => {
    const clean = sanitizeRichText('<pre><code>SELECT * FROM OINV WHERE "DocNum" &lt; 5</code></pre><a href="https://help.sap.com" target="_self">SAP</a>');
    expect(clean).toContain("<pre><code>SELECT * FROM OINV");
    expect(clean).toContain('href="https://help.sap.com"');
    expect(clean).toContain('rel="noopener noreferrer nofollow"');
    expect(clean).toContain('target="_blank"');
    expect(clean).not.toContain("_self");
  });
});

describe("htmlToText / textToHtml", () => {
  it("wandelt HTML in lesbaren Klartext", () => {
    expect(htmlToText("<p>Erste Zeile</p><ul><li>eins</li><li>zwei</li></ul><p>A &amp; B &lt;c&gt;</p>")).toBe("Erste Zeile\n• eins\n• zwei\nA & B <c>");
    expect(isEmptyHtml("<p> </p><p><br></p>")).toBe(true);
    expect(isEmptyHtml("<p>x</p>")).toBe(false);
  });
  it("bleibt bei sehr langen Leerzeichenfolgen schnell (kein quadratisches Verhalten)", () => {
    const started = performance.now();
    const text = htmlToText(`<p>a${" ".repeat(400_000)}b</p><p>c${" ".repeat(400_000)}</p>`);
    expect(performance.now() - started).toBeLessThan(1500);
    expect(text.startsWith("a")).toBe(true);
    expect(text.endsWith("c")).toBe(true);
  });
  it("maskiert Klartext sicher als HTML", () => {
    expect(textToHtml('a < b & "c"\nzweite Zeile\n\nAbsatz')).toBe("<p>a &lt; b &amp; &quot;c&quot;<br>zweite Zeile</p><p>Absatz</p>");
  });
});

describe("Formate und Eingaben", () => {
  it("liest Dauern in den üblichen Schreibweisen", () => {
    expect(parseDuration("45")).toBe(45);
    expect(parseDuration("90 min")).toBe(90);
    expect(parseDuration("1:30")).toBe(90);
    expect(parseDuration("1,5h")).toBe(90);
    expect(parseDuration("2 Std")).toBe(120);
    expect(parseDuration("0,25")).toBe(15);
    expect(parseDuration("abc")).toBeNull();
    expect(parseDuration("")).toBeNull();
    expect(parseDuration("1:75")).toBeNull();
  });
  it("liest Geldbeträge mit Komma, Punkt und Tausendertrennzeichen", () => {
    expect(parseMoneyToCents("125")).toBe(12500);
    expect(parseMoneyToCents("125,50")).toBe(12550);
    expect(parseMoneyToCents("125.5")).toBe(12550);
    expect(parseMoneyToCents("1.250,00 €")).toBe(125000);
    expect(parseMoneyToCents("-5")).toBeNull();
    expect(parseMoneyToCents("x")).toBeNull();
  });
  it("formatiert Dauern, Uhren, Fristen und Initialen", () => {
    expect(formatMinutes(95)).toBe("1:35 h");
    expect(formatMinutes(0)).toBe("0:00 h");
    expect(formatClock(3725)).toBe("01:02:05");
    const now = new Date("2030-01-01T12:00:00Z");
    expect(formatDue("2030-01-01T12:45:00Z", now)).toBe("in 45 Min.");
    expect(formatDue("2030-01-01T09:30:00Z", now)).toBe("seit 2 Std. 30 Min. überfällig");
    expect(formatDue("2030-01-06T12:00:00Z", now)).toBe("in 5 Tagen");
    expect(formatDue("2029-12-29T12:00:00Z", now)).toBe("seit 3 Tagen überfällig");
    expect(formatDue("2029-12-29T12:00:00Z", now, true)).toBe("3 Tage überfällig");
    expect(formatDue("2030-01-01T09:30:00Z", now, true)).toBe("2 Std. überfällig");
    expect(initials("Sabine Weber")).toBe("SW");
    expect(initials("  ")).toBe("?");
  });
});
