import { describe, expect, it } from "vitest";
import { buildForwardSubject, buildOutboundSubject } from "@/modules/mail/subject";
import { renderSurveyHtml } from "@/modules/survey/template";
import { formatBusinessDuration, formatBusinessHours, slaPromise } from "@/modules/tickets/sla-promise";
import { langFromAcceptLanguage, parsePortalLang, portalFormat, portalText, resolvePortalLang } from "./i18n/portal";
import { detectLanguage, effectiveLanguage, pickVariant } from "./language";

describe("Sprache: Auswahl und Rückfall", () => {
  it("Ansprechpartner → Standard des Kunden → Deutsch", () => {
    expect(effectiveLanguage("EN", "DE")).toBe("EN");
    expect(effectiveLanguage(null, "EN")).toBe("EN");
    expect(effectiveLanguage(null, null)).toBe("DE");
    expect(effectiveLanguage("DE", "EN")).toBe("DE");
  });

  it("Fassungen: Englisch nur mit englischem Text, sonst Deutsch – samt Sprache der E-Mail", () => {
    expect(pickVariant("<p>Hallo</p>", "<p>Hello</p>", "EN")).toEqual({ text: "<p>Hello</p>", language: "EN" });
    expect(pickVariant("<p>Hallo</p>", null, "EN")).toEqual({ text: "<p>Hallo</p>", language: "DE" });
    expect(pickVariant("<p>Hallo</p>", "<p> </p>", "EN")).toEqual({ text: "<p>Hallo</p>", language: "DE" });
    expect(pickVariant("<p>Hallo</p>", "<p>Hello</p>", "DE")).toEqual({ text: "<p>Hallo</p>", language: "DE" });
  });

  it("erkennt Deutsch und Englisch, bei Unklarem nichts", () => {
    expect(detectLanguage("Dear support team, we have a problem with the VPN. Could you please check it? Thanks")).toBe("EN");
    expect(detectLanguage("Sehr geehrte Damen und Herren, wir haben ein Problem mit dem VPN. Können Sie bitte helfen?")).toBe("DE");
    expect(detectLanguage("Fehler 0x80070005")).toBeNull();
    expect(detectLanguage("")).toBeNull();
    expect(detectLanguage(null)).toBeNull();
  });
});

describe("Sprache: Betreff, Zeiten, Umfrage", () => {
  it("Präfixe folgen der Sprache: AW:/RE: und WG:/FW:", () => {
    expect(buildOutboundSubject({ ticketSubject: "Drucker", ticketNumber: 7, threadSubject: "Drucker", tag: "SD", language: "EN" })).toBe("RE: Drucker [SD-7]");
    expect(buildOutboundSubject({ ticketSubject: "Drucker", ticketNumber: 7, threadSubject: "AW: Drucker", tag: "SD", language: "EN" })).toBe("RE: Drucker [SD-7]");
    expect(buildOutboundSubject({ ticketSubject: "Drucker", ticketNumber: 7, threadSubject: "RE: Drucker", tag: "SD" })).toBe("AW: Drucker [SD-7]");
    expect(buildForwardSubject({ ticketSubject: "Drucker", ticketNumber: 7, tag: "SD", language: "EN" })).toBe("FW: Drucker [SD-7]");
    expect(buildForwardSubject({ ticketSubject: "Drucker", ticketNumber: 7, tag: "SD" })).toBe("WG: Drucker [SD-7]");
  });

  it("Antwortzeit-Versprechen auf Englisch", () => {
    const bh = { workdays: [1, 2, 3, 4, 5], dayStartMinutes: 480, dayEndMinutes: 1020 };
    expect(formatBusinessHours(bh, "EN")).toBe("Mon–Fri 8:00–17:00");
    expect(formatBusinessDuration(240, bh, "EN")).toBe("4 hours");
    expect(formatBusinessDuration(150, bh, "EN")).toBe("2.5 hours");
    expect(formatBusinessDuration(540, bh, "EN")).toBe("1 business day");
    expect(formatBusinessHours({ workdays: [1, 2, 3, 4, 5, 6, 7], dayStartMinutes: 0, dayEndMinutes: 1440 }, "EN")).toBe("around the clock");
    const policy = { ...bh, timezone: "Europe/Berlin", targets: [{ priority: "HIGH" as const, firstResponseMinutes: 120 }] };
    expect(slaPromise(policy, "HIGH", "EN")).toMatchObject({ firstResponse: "2 hours", businessHours: "Mon–Fri 8:00–17:00" });
    expect(slaPromise(policy, "HIGH")).toMatchObject({ firstResponse: "2 Stunden" });
  });

  it("Umfrage: Links und Hinweis „automatisch gesendet“ in der Sprache der Einleitung", () => {
    const en = renderSurveyHtml("<p>Hello</p>", { ticketReference: "SD-1", ticketSubject: "x", contactName: null }, "https://portal.example", "EN");
    expect(en).toContain("Satisfied");
    expect(en).toContain("Dissatisfied");
    expect(en).toContain("This email was sent automatically");
    expect(en).not.toContain("automatisch gesendet");
    const de = renderSurveyHtml("<p>Hallo</p>", { ticketReference: "SD-1", ticketSubject: "x", contactName: null }, "https://portal.example");
    expect(de).toContain("Unzufrieden");
    expect(de).toContain("automatisch gesendet");
  });
});

describe("Kundenportal: Sprache und Texte", () => {
  it("Wahl im Portal → Ansprechpartner → Browser", () => {
    expect(parsePortalLang("en")).toBe("EN");
    expect(parsePortalLang("fr")).toBeNull();
    expect(resolvePortalLang({ cookie: "en", contact: "DE" })).toBe("EN");
    expect(resolvePortalLang({ cookie: null, contact: "EN", acceptLanguage: "de-DE" })).toBe("EN");
    expect(resolvePortalLang({ acceptLanguage: "en-US,en;q=0.9,de;q=0.8" })).toBe("EN");
    expect(resolvePortalLang({ acceptLanguage: "fr-FR,de;q=0.7,en;q=0.5" })).toBe("DE");
    expect(langFromAcceptLanguage("de;q=0.4, en-GB;q=0.9")).toBe("EN");
    expect(langFromAcceptLanguage(undefined)).toBe("DE");
  });

  it("jeder Text hat eine englische Fassung, die sich von der deutschen unterscheidet", () => {
    const de = portalText("DE");
    const en = portalText("EN");
    const keys = (o: object, prefix = ""): string[] => Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? keys(v as object, `${prefix}${k}.`) : [`${prefix}${k}`]));
    expect(keys(en).sort()).toEqual(keys(de).sort());
    expect(en.status.waiting_for_you).toBe("Waiting for your reply");
    expect(en.list.waiting(2)).toBe("2 tickets are waiting for your reply.");
    expect(en.detail.expected("24 Oct 2026, 14:00")).toBe("We expect to get back to you by 24 Oct 2026, 14:00.");
    expect(portalFormat("EN").bytes(1_572_864)).toBe("1.5 MB");
    expect(portalFormat("DE").bytes(1_572_864)).toBe("1,5 MB");
  });
});
