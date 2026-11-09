import { describe, expect, it } from "vitest";
import { greetingHtml, greetingText, isOnlyGreeting, parseSalutation, personalizeDraftGreeting } from "./greeting";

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
