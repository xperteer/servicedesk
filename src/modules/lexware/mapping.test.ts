import { describe, expect, it } from "vitest";
import { cleanText, extractDomains, mapLexwareContact, nameKey } from "./mapping";

const ID = "0f6e6b4f-3a2b-4c1d-9e8f-7a6b5c4d3e2f";

const company = (overrides: Record<string, unknown> = {}) => ({
  id: ID,
  version: 3,
  roles: { customer: { number: 10042 } },
  company: {
    name: "Muster Maschinenbau GmbH",
    contactPersons: [
      { salutation: "Frau", firstName: "Erika", lastName: "Muster", primary: true, emailAddress: "Erika.Muster@Muster-Maschinenbau.de", phoneNumber: "+49 89 123" },
      { salutation: "Herr", firstName: "Max", lastName: "Privat", primary: false, emailAddress: "max.privat@gmail.com" },
      { salutation: "Herr", firstName: "Ohne", lastName: "Adresse", primary: false },
    ],
  },
  addresses: { billing: [{ supplement: "Gebäude 2", street: "Musterstraße 1", zip: "80331", city: "München", countryCode: "DE" }] },
  emailAddresses: { business: ["info@muster-maschinenbau.de"], office: ["buero@muster-gruppe.example"], private: ["chef@privat-domain.example"], other: ["service@web.de"] },
  phoneNumbers: { business: ["+49 89 1000"], mobile: ["+49 170 1"] },
  archived: false,
  ...overrides,
});

describe("Lexware: Abbildung eines Kontakts", () => {
  it("übernimmt Firmen mit Name, Kundennummer, Anschrift, Telefon, Domains und Ansprechpartnern", () => {
    const result = mapLexwareContact(company());
    expect(result.kind).toBe("customer");
    if (result.kind !== "customer") return;
    const c = result.customer;
    expect(c).toMatchObject({ lexwareId: ID, version: 3, name: "Muster Maschinenbau GmbH", customerNumber: "10042", archived: false, phone: "+49 89 1000" });
    expect(c.address).toBe("Gebäude 2\nMusterstraße 1\n80331 München");
    // Firmenadressen (geschäftlich, Büro, sonstige) und Ansprechpartner – nie „privat“, nie Freemail.
    expect(c.domains).toEqual(["muster-maschinenbau.de", "muster-gruppe.example"]);
    expect(c.publicDomains).toEqual(["web.de", "gmail.com"]);
    expect(c.contacts).toEqual([
      { email: "erika.muster@muster-maschinenbau.de", firstName: "Erika", lastName: "Muster", nameFromLexware: true, salutation: "MS", phone: "+49 89 123", primary: true },
      { email: "max.privat@gmail.com", firstName: "Max", lastName: "Privat", nameFromLexware: true, salutation: "MR", phone: null, primary: false },
    ]);
    expect(c.contactsWithoutEmail).toBe(1);
  });

  it("überspringt Privatpersonen und Firmen ohne Namen", () => {
    const person = mapLexwareContact({ id: ID, version: 1, roles: { customer: { number: 1 } }, person: { firstName: "Paula", lastName: "Privat" }, emailAddresses: { private: ["paula@gmx.de"] } });
    expect(person).toEqual({ kind: "skip", lexwareId: ID, name: null, reason: "Privatperson (kein Firmenkontakt)" });
    const noName = mapLexwareContact(company({ company: { name: " " } }));
    expect(noName).toMatchObject({ kind: "skip", reason: "Firmenname fehlt oder ist kürzer als 2 Zeichen" });
  });

  it("weist ungültige Einträge ab, ohne zu werfen", () => {
    expect(mapLexwareContact(null)).toMatchObject({ kind: "invalid", lexwareId: null });
    expect(mapLexwareContact({ id: "../../etc/passwd", company: { name: "X GmbH" } })).toMatchObject({ kind: "invalid", lexwareId: "../../etc/passwd" });
    expect(mapLexwareContact({ id: ID, company: "kein Objekt" })).toMatchObject({ kind: "invalid", lexwareId: ID });
  });

  it("verträgt fehlende und fehlerhafte Teilangaben", () => {
    const result = mapLexwareContact({ id: ID.toUpperCase(), company: { name: "Kurz AG", contactPersons: "kaputt" }, roles: { customer: {} }, addresses: { billing: "kaputt" }, emailAddresses: { business: [42] }, version: "x" });
    expect(result).toMatchObject({ kind: "customer", customer: { lexwareId: ID, name: "Kurz AG", customerNumber: null, version: null, address: null, phone: null, domains: [], contacts: [], archived: false } });
  });

  it("kennzeichnet archivierte Kontakte und nennt fremde Länder in der Anschrift", () => {
    const result = mapLexwareContact(company({ archived: true, addresses: { billing: [{ street: "Bahnhofstrasse 5", zip: "8001", city: "Zürich", countryCode: "ch" }] } }));
    expect(result).toMatchObject({ kind: "customer", customer: { archived: true, address: "Bahnhofstrasse 5\n8001 Zürich\nCH" } });
  });

  it("leitet fehlende Namen von Ansprechpartnern ab und kennzeichnet das", () => {
    const result = mapLexwareContact(
      company({ company: { name: "Namenlos GmbH", contactPersons: [{ firstName: "Nur", emailAddress: "nur@namenlos.example" }, { emailAddress: "anna.berg@namenlos.example" }, { emailAddress: "ANNA.BERG@namenlos.example", lastName: "Doppelt" }] } }),
    );
    if (result.kind !== "customer") throw new Error(result.kind);
    expect(result.customer.contacts).toEqual([
      { email: "nur@namenlos.example", firstName: null, lastName: "Nur", nameFromLexware: true, salutation: null, phone: null, primary: false },
      { email: "anna.berg@namenlos.example", firstName: "Anna", lastName: "Berg", nameFromLexware: false, salutation: null, phone: null, primary: false },
    ]);
  });

  it("bereinigt Texte aus der fremden Quelle", () => {
    expect(cleanText("  Firma\u0000 ‮GmbH\n\t ", 200)).toBe("Firma GmbH");
    expect(cleanText("a".repeat(300), 200)).toHaveLength(200);
    expect(cleanText(42 as unknown as string, 10)).toBeNull();
    const result = mapLexwareContact(company({ company: { name: "Firma\u0007 mit\nZeilenumbruch" } }));
    expect(result).toMatchObject({ kind: "customer", customer: { name: "Firma mit Zeilenumbruch" } });
  });
});

describe("Lexware: Domains und Namen", () => {
  it("nimmt nur gültige Firmendomains, ohne Freemail und ohne Duplikate", () => {
    expect(extractDomains(["a@firma.de", "B@FIRMA.DE", "x@gmail.com", "y@t-online.de", "kaputt", "z@sub.firma.de", "q@localhost"])).toEqual({ domains: ["firma.de", "sub.firma.de"], publicDomains: ["gmail.com", "t-online.de"] });
  });

  it("begrenzt auf 20 Domains", () => {
    expect(extractDomains(Array.from({ length: 25 }, (_, i) => `a@firma${i}.de`)).domains).toHaveLength(20);
  });

  it("vergleicht Namen ohne Groß-/Kleinschreibung und Leerraum", () => {
    expect(nameKey("  Beta   Logistik AG ")).toBe(nameKey("beta logistik ag"));
    expect(nameKey("Müller GmbH")).toBe(nameKey("MÜLLER GMBH"));
  });
});
