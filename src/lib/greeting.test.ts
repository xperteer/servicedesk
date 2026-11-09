import { describe, expect, it } from "vitest";
import { greetingHtml, greetingText, isOnlyGreeting, learnGreeting, parseSalutation, personalizeDraftGreeting } from "./greeting";

describe("Anrede", () => {
  it("mit Herr/Frau, mit vollem Namen oder allgemein", () => {
    expect(greetingText({ salutation: "MS", firstName: "Anna", lastName: "Albrecht" })).toBe("Guten Tag Frau Albrecht,");
    expect(greetingText({ salutation: "MR", lastName: "Müller" }, "EN")).toBe("Hello Mr Müller,");
    expect(greetingText({ firstName: "Anna", lastName: "Albrecht" })).toBe("Guten Tag Anna Albrecht,");
    expect(greetingText({ lastName: "info" })).toBe("Guten Tag,");
    expect(greetingText(null, "EN")).toBe("Hello,");
  });
  it("Editorinhalt nur mit Anrede gilt als leer", () => {
    const g = "Guten Tag Frau Albrecht,";
    expect(isOnlyGreeting(greetingHtml(g), [g])).toBe(true);
    expect(isOnlyGreeting("<p>Guten Tag Frau Albrecht,</p><p>Danke</p>", [g])).toBe(false);
    expect(isOnlyGreeting("<p></p>", [g])).toBe(true);
    expect(greetingHtml("A & <B>")).toBe("<p>A &amp; &lt;B&gt;</p><p></p>");
  });
  it("ersetzt die allgemeine Anrede eines Entwurfs", () => {
    expect(personalizeDraftGreeting("<p>Guten Tag,</p><p>Text</p>", "Guten Tag Herr Kurz,")).toBe("<p>Guten Tag Herr Kurz,</p><p>Text</p>");
    expect(personalizeDraftGreeting("<p>Danke,</p>", "Guten Tag Herr Kurz,")).toBe("<p>Danke,</p>");
  });
  it("liest die Anrede aus Lexware", () => {
    expect(parseSalutation("Herr")).toBe("MR");
    expect(parseSalutation("Frau")).toBe("MS");
    expect(parseSalutation("Mrs.")).toBe("MS");
    expect(parseSalutation("Firma")).toBeNull();
  });
});

describe("Anrede aus früheren Antworten", () => {
  const anna = { firstName: "Anna", lastName: "Albrecht" };
  it("übernimmt die häufigste persönliche Anrede und erkennt Frau/Herr", () => {
    const r = learnGreeting(["Guten Tag Frau Albrecht,\n\nanbei …", "Guten Tag,\nkurz …", "Guten Tag Frau Albrecht,\ndanke", "Hallo Tom,\nan Tom im CC"], anna);
    expect(r.greeting.DE).toBe("Guten Tag Frau Albrecht,");
    expect(r.salutation).toBe("MS");
    expect(r.basedOn).toBe(2);
  });
  it("Du-Form und Englisch getrennt", () => {
    const r = learnGreeting(["Hallo Anna,\nkurz", "Hi Anna,\nthe fix", "Hallo Anna!\nmehr"], anna);
    expect(r.greeting).toEqual({ DE: "Hallo Anna,", EN: "Hi Anna," });
    expect(r.salutation).toBeNull();
  });
  it("Herr über „Sehr geehrter Herr …“; nichts ohne Namen", () => {
    expect(learnGreeting(["Sehr geehrter Herr Kurz,\nText"], { lastName: "Kurz" }).salutation).toBe("MR");
    expect(learnGreeting(["Guten Tag,\nText"], anna)).toEqual({ greeting: { DE: null, EN: null }, salutation: null, basedOn: 0 });
    expect(learnGreeting(["Hallo Annabell,\nText"], anna).basedOn).toBe(0);
  });
});
