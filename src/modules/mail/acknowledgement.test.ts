import { describe, expect, it } from "vitest";
import { ValidationError } from "@/lib/errors";
import { cleanAcknowledgementHtml, DEFAULT_ACKNOWLEDGEMENT_HTML, renderAcknowledgement, unknownAcknowledgementPlaceholders } from "./acknowledgement";

describe("Eingangsbestätigung: Text und Platzhalter", () => {
  it("setzt die Platzhalter maskiert ein", () => {
    const html = renderAcknowledgement("<p>Hallo {{contact.name}}, Nummer {{ ticket.number }}: {{ticket.subject}}</p>", {
      ticketReference: "SD-1042",
      ticketSubject: '<img src="https://tracker.example/p.gif" onerror="alert(1)"> & "Druck"',
      contactName: "Anna <b>Albrecht</b>",
    });
    expect(html).toBe("<p>Hallo Anna &lt;b&gt;Albrecht&lt;/b&gt;, Nummer SD-1042: &lt;img src=\"https://tracker.example/p.gif\" onerror=\"alert(1)\"&gt; &amp; \"Druck\"</p>");
    expect(html).not.toContain("<img");
  });

  it("lässt einen fehlenden Namen leer und bereinigt das Ergebnis", () => {
    expect(renderAcknowledgement('<p onclick="x()">Guten Tag {{contact.name}},</p><script>alert(1)</script>', { ticketReference: "SD-7", ticketSubject: "x", contactName: null })).toBe("<p>Guten Tag ,</p>");
  });

  it("erkennt unbekannte Platzhalter", () => {
    expect(unknownAcknowledgementPlaceholders(DEFAULT_ACKNOWLEDGEMENT_HTML)).toEqual([]);
    expect(unknownAcknowledgementPlaceholders("{{agent.name}} {{ticket.number}} {{ ticket.nummer }} {{agent.name}}")).toEqual(["{{agent.name}}", "{{ticket.nummer}}"]);
    expect(() => cleanAcknowledgementHtml("<p>{{agent.email}}</p>")).toThrow(ValidationError);
  });

  it("bereinigt den gespeicherten Text; ein leerer Text gilt als keiner", () => {
    expect(cleanAcknowledgementHtml(null)).toBeNull();
    expect(cleanAcknowledgementHtml("<p>  </p><p><br></p>")).toBeNull();
    expect(cleanAcknowledgementHtml('<p style="position:fixed">Danke</p><iframe src="https://x.example"></iframe>')).toBe("<p>Danke</p>");
    expect(cleanAcknowledgementHtml(DEFAULT_ACKNOWLEDGEMENT_HTML)).toBe(DEFAULT_ACKNOWLEDGEMENT_HTML);
  });
});
