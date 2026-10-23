import { describe, expect, it } from "vitest";
import { ValidationError } from "@/lib/errors";
import { cleanFeedback, ratingFromParam, SURVEY_CHANGE_DAYS, surveyExpiry, surveySkipReason, surveyWindow, throttleSince, type SurveyTicketFacts } from "./policy";
import { cleanSurveyHtml, DEFAULT_SURVEY_HTML, injectSurveyToken, renderSurveyHtml, SURVEY_TOKEN_MARKER, unknownSurveyPlaceholders } from "./template";
import { signSurveyToken, verifySurveyToken } from "./token";

const SECRET = "test-secret-0123456789abcdefghijklmnopqrstuvwxyz";
const ID = "cmb1x2y3z4a5b6c7d8e9f0g1h";
const DAY = 86_400_000;

describe("Zufriedenheitsumfrage: Token", () => {
  const sent = new Date("2026-10-01T08:00:00.000Z");
  const expires = surveyExpiry(sent);

  it("signiert und prüft einen Link – 30 Tage gültig", () => {
    const token = signSurveyToken(SECRET, ID, expires);
    expect(token.startsWith(`${ID}.`)).toBe(true);
    expect(token).toMatch(/^[a-z0-9]+\.[0-9a-z]+\.[A-Za-z0-9_-]{43}$/);
    expect(verifySurveyToken(SECRET, token, new Date(sent.getTime() + 29 * DAY))).toEqual({ ok: true, surveyId: ID, expiresAt: expires });
    expect(verifySurveyToken(SECRET, token, new Date(sent.getTime() + 30 * DAY))).toEqual({ ok: false, reason: "expired", surveyId: ID, expiresAt: expires });
  });

  it("lehnt veränderte, fremd signierte und unsinnige Tokens ab", () => {
    const token = signSurveyToken(SECRET, ID, expires);
    const [id, exp, sig] = token.split(".") as [string, string, string];
    const now = new Date(sent.getTime() + DAY);
    // Andere Umfrage mit derselben Signatur
    expect(verifySurveyToken(SECRET, `${id.slice(0, -1)}x.${exp}.${sig}`, now)).toEqual({ ok: false, reason: "invalid" });
    // Verlängerter Ablauf
    expect(verifySurveyToken(SECRET, `${id}.${(parseInt(exp, 36) + 86_400).toString(36)}.${sig}`, now)).toEqual({ ok: false, reason: "invalid" });
    // Anderer Schlüssel
    expect(verifySurveyToken("anderer-schluessel-0123456789abcdefghijklmnop", token, now)).toEqual({ ok: false, reason: "invalid" });
    for (const bad of ["", "abc", `${id}.${exp}`, `${id}.${exp}.${sig}.x`, `${id}.${exp}.${sig.slice(1)}`, `${"a".repeat(200)}.1.${sig}`, `<script>.${exp}.${sig}`]) {
      expect(verifySurveyToken(SECRET, bad, now)).toEqual({ ok: false, reason: "invalid" });
    }
  });
});

describe("Zufriedenheitsumfrage: Fristen", () => {
  const sent = new Date("2026-10-01T08:00:00.000Z");
  const expiresAt = surveyExpiry(sent);

  it("ist offen bis zum Ablauf und danach abgelaufen", () => {
    expect(surveyWindow({ expiresAt, firstRespondedAt: null }, new Date(sent.getTime() + DAY))).toEqual({ state: "open" });
    expect(surveyWindow({ expiresAt, firstRespondedAt: null }, expiresAt)).toEqual({ state: "expired" });
  });

  it("lässt eine Bewertung 7 Tage lang ändern – höchstens bis zum Ablauf des Links", () => {
    const first = new Date(sent.getTime() + 2 * DAY);
    expect(surveyWindow({ expiresAt, firstRespondedAt: first }, new Date(first.getTime() + 6 * DAY))).toEqual({ state: "changeable", until: new Date(first.getTime() + SURVEY_CHANGE_DAYS * DAY) });
    expect(surveyWindow({ expiresAt, firstRespondedAt: first }, new Date(first.getTime() + 7 * DAY))).toEqual({ state: "final" });
    const late = new Date(sent.getTime() + 28 * DAY);
    expect(surveyWindow({ expiresAt, firstRespondedAt: late }, new Date(late.getTime() + DAY))).toEqual({ state: "changeable", until: expiresAt });
    expect(surveyWindow({ expiresAt, firstRespondedAt: late }, new Date(late.getTime() + 3 * DAY))).toEqual({ state: "final" });
  });

  it("liest die Vorauswahl aus dem Link", () => {
    expect(ratingFromParam("zufrieden")).toBe("SATISFIED");
    expect(ratingFromParam(" Unzufrieden ")).toBe("UNSATISFIED");
    expect(ratingFromParam(["neutral", "zufrieden"])).toBe("NEUTRAL");
    expect(ratingFromParam("SATISFIED")).toBeNull();
    expect(ratingFromParam(undefined)).toBeNull();
  });

  it("bereinigt den Kommentar", () => {
    expect(cleanFeedback("  ")).toBeNull();
    expect(cleanFeedback("Danke\r\nfür\u0007 die Hilfe ")).toBe("Danke\nfür die Hilfe");
    expect(cleanFeedback("x".repeat(3000))).toHaveLength(2000);
  });
});

describe("Zufriedenheitsumfrage: wer eine Umfrage erhält", () => {
  const ticket: SurveyTicketFacts = {
    status: "SOLVED",
    channel: "EMAIL",
    deletedAt: null,
    mergedIntoId: null,
    lastCustomerMessageAt: new Date(),
    lastAgentReplyAt: new Date(),
    organization: { isActive: true, surveyOptOut: false },
    contact: { isActive: true, email: "anna@alpha.example" },
  };
  const base = { enabled: true, ticket, hasSurvey: false, recentEmailSurvey: false };

  it("per E-Mail nur, wenn alle Bedingungen erfüllt sind", () => {
    expect(surveySkipReason(base, "EMAIL")).toBeNull();
    expect(surveySkipReason({ ...base, enabled: false }, "EMAIL")).toBe("disabled");
    expect(surveySkipReason({ ...base, ticket: { ...ticket, status: "OPEN" } }, "EMAIL")).toBe("not_solved");
    expect(surveySkipReason({ ...base, ticket: { ...ticket, deletedAt: new Date() } }, "EMAIL")).toBe("trash");
    expect(surveySkipReason({ ...base, ticket: { ...ticket, mergedIntoId: "x" } }, "EMAIL")).toBe("merged");
    expect(surveySkipReason({ ...base, ticket: { ...ticket, channel: "MONITORING" } }, "EMAIL")).toBe("channel");
    expect(surveySkipReason({ ...base, hasSurvey: true }, "EMAIL")).toBe("already_surveyed");
    expect(surveySkipReason({ ...base, ticket: { ...ticket, organization: { isActive: true, surveyOptOut: true } } }, "EMAIL")).toBe("organization_excluded");
    expect(surveySkipReason({ ...base, ticket: { ...ticket, contact: null } }, "EMAIL")).toBe("no_contact");
    expect(surveySkipReason({ ...base, ticket: { ...ticket, contact: { isActive: true, email: null } } }, "EMAIL")).toBe("no_email");
    expect(surveySkipReason({ ...base, ticket: { ...ticket, lastCustomerMessageAt: null, lastAgentReplyAt: null } }, "EMAIL")).toBe("internal_only");
    expect(surveySkipReason({ ...base, recentEmailSurvey: true }, "EMAIL")).toBe("recently_surveyed");
  });

  it("im Kundenportal ohne E-Mail-Adresse und ohne Abstand je Ansprechpartner", () => {
    expect(surveySkipReason({ ...base, recentEmailSurvey: true, ticket: { ...ticket, contact: { isActive: true, email: null } } }, "PORTAL")).toBeNull();
    expect(surveySkipReason({ ...base, ticket: { ...ticket, organization: { isActive: true, surveyOptOut: true } } }, "PORTAL")).toBe("organization_excluded");
  });

  it("zählt den Abstand je Ansprechpartner in Tagen zurück", () => {
    expect(throttleSince(new Date("2026-10-15T12:00:00Z"), 14)).toEqual(new Date("2026-10-01T12:00:00Z"));
  });
});

describe("Zufriedenheitsumfrage: Text und Links", () => {
  const base = "https://support.example.com";

  it("setzt Platzhalter maskiert ein und hängt die drei Links ohne Token an", () => {
    const html = renderSurveyHtml("<p>Hallo {{contact.name}}: {{ticket.subject}} ({{ticket.number}})</p>", { ticketReference: "SD-1042", ticketSubject: "<b>Druck</b> & Co", contactName: "Anna" }, base);
    expect(html).toContain("Hallo Anna: &lt;b&gt;Druck&lt;/b&gt; &amp; Co (SD-1042)");
    expect(html).toContain(`href="${base}/umfrage/${SURVEY_TOKEN_MARKER}?bewertung=zufrieden"`);
    expect(html).toContain(`href="${base}/umfrage/${SURVEY_TOKEN_MARKER}?bewertung=neutral"`);
    expect(html).toContain(`href="${base}/umfrage/${SURVEY_TOKEN_MARKER}?bewertung=unzufrieden"`);
    expect(html).toContain("automatisch gesendet");
  });

  it("setzt erst beim Versand das Token ein – nur in die eigenen Links", () => {
    const stored = renderSurveyHtml('<p>Text <a href="https://example.com/x">fremd</a></p>', { ticketReference: "SD-1", ticketSubject: "x", contactName: null }, base);
    const sent = injectSurveyToken(stored, base, "abc.def.ghi");
    expect(sent).not.toContain(SURVEY_TOKEN_MARKER);
    expect(sent).toContain(`href="${base}/umfrage/abc.def.ghi?bewertung=zufrieden"`);
    expect(sent).toContain(`href="${base}/umfrage/abc.def.ghi?bewertung=unzufrieden"`);
    expect(sent).toMatch(/bewertung=zufrieden"[^>]*style="display:inline-block/);
    expect(sent).toContain('<a href="https://example.com/x" rel="noopener noreferrer nofollow" target="_blank">fremd</a>');
    // Ein Link auf einen fremden Host mit demselben Pfad bleibt unverändert.
    expect(injectSurveyToken(`<a href="https://evil.example/umfrage/${SURVEY_TOKEN_MARKER}">x</a>`, base, "t")).toContain(SURVEY_TOKEN_MARKER);
  });

  it("prüft den Einleitungstext", () => {
    expect(unknownSurveyPlaceholders(DEFAULT_SURVEY_HTML)).toEqual([]);
    expect(cleanSurveyHtml(DEFAULT_SURVEY_HTML)).toBe(DEFAULT_SURVEY_HTML);
    expect(cleanSurveyHtml("<p> </p>")).toBeNull();
    expect(() => cleanSurveyHtml("<p>{{agent.name}}</p>")).toThrow(ValidationError);
  });
});
