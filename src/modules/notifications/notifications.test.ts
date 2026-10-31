import { describe, expect, it } from "vitest";
import { defaultChannels, deviceLabel, effectiveSettings, isQuietTime, isUrgent, notificationSettingsSchema, quietDecision, resolveChannels, storedChannels, type StoredSettings } from "./preferences";
import { staffMailContent } from "./staff-mail";

const settings = (overrides: Partial<StoredSettings> = {}): StoredSettings => ({
  channels: {},
  quietHoursEnabled: true,
  quietStartMinutes: 20 * 60,
  quietEndMinutes: 7 * 60,
  quietWeekends: false,
  urgentBypassesQuiet: true,
  timezone: "Europe/Berlin",
  ...overrides,
});

describe("Kanäle je Benachrichtigungsart", () => {
  it("Vorgaben: Glocke immer, Push für Zuweisung, Kundenantwort, Erwähnung und SLA, E-Mail nie", () => {
    expect(defaultChannels("TICKET_ASSIGNED")).toEqual({ inApp: true, push: true, email: false });
    expect(defaultChannels("CUSTOMER_REPLY").push).toBe(true);
    expect(defaultChannels("MENTION").push).toBe(true);
    expect(defaultChannels("SLA_BREACHED").push).toBe(true);
    expect(defaultChannels("SLA_AT_RISK").push).toBe(true);
    expect(defaultChannels("TICKET_CREATED_BY_EMAIL")).toEqual({ inApp: true, push: true, email: false });
    expect(defaultChannels("TICKET_CREATED_BY_PORTAL").push).toBe(true);
    expect(defaultChannels("RULE_NOTIFICATION").push).toBe(false);
  });

  it("gespeicherte Einstellung schlägt die Vorgabe; Ungültiges fällt auf die Vorgabe zurück; Test immer über alle Kanäle", () => {
    const s = settings({ channels: { MENTION: { inApp: false, push: false, email: true }, CUSTOMER_REPLY: { inApp: "ja" }, UNBEKANNT: { inApp: true, push: true, email: true } } });
    expect(resolveChannels(s, "MENTION")).toEqual({ inApp: false, push: false, email: true });
    expect(resolveChannels(s, "CUSTOMER_REPLY")).toEqual(defaultChannels("CUSTOMER_REPLY"));
    expect(Object.keys(storedChannels(s.channels))).toEqual(["MENTION", "UNBEKANNT"]);
    expect(resolveChannels(null, "TEST")).toEqual({ inApp: true, push: true, email: true });
    expect(effectiveSettings(null).channels.TICKET_ASSIGNED).toEqual({ inApp: true, push: true, email: false });
    expect(effectiveSettings(null).quietHoursEnabled).toBe(false);
  });

  it("prüft die Eingabe: nur einstellbare Arten, Minuten eines Tages, gültige Zeitzone", () => {
    const base = { channels: {}, quietHoursEnabled: false, quietStartMinutes: 1200, quietEndMinutes: 420, quietWeekends: false, urgentBypassesQuiet: true, timezone: "Europe/Berlin" };
    expect(notificationSettingsSchema.safeParse(base).success).toBe(true);
    expect(notificationSettingsSchema.safeParse({ ...base, channels: { TEST: { inApp: true, push: true, email: true } } }).success).toBe(false);
    expect(notificationSettingsSchema.safeParse({ ...base, quietEndMinutes: 1440 }).success).toBe(false);
    expect(notificationSettingsSchema.safeParse({ ...base, timezone: "Mond/Krater" }).success).toBe(false);
  });
});

describe("Ruhezeit", () => {
  // 27.10.2026 ist ein Dienstag (MEZ, UTC+1).
  const at = (iso: string) => new Date(iso);

  it("über Mitternacht: 20:00–07:00 Berlin", () => {
    expect(isQuietTime(at("2026-10-27T18:59:00Z"), settings())).toBe(false); // 19:59
    expect(isQuietTime(at("2026-10-27T19:00:00Z"), settings())).toBe(true); // 20:00
    expect(isQuietTime(at("2026-10-28T05:59:00Z"), settings())).toBe(true); // 06:59
    expect(isQuietTime(at("2026-10-28T06:00:00Z"), settings())).toBe(false); // 07:00
  });

  it("innerhalb eines Tages, ganztägig, ausgeschaltet und am Wochenende", () => {
    const lunch = settings({ quietStartMinutes: 12 * 60, quietEndMinutes: 13 * 60 });
    expect(isQuietTime(at("2026-10-27T11:30:00Z"), lunch)).toBe(true);
    expect(isQuietTime(at("2026-10-27T12:00:00Z"), lunch)).toBe(false);
    expect(isQuietTime(at("2026-10-27T12:00:00Z"), settings({ quietStartMinutes: 600, quietEndMinutes: 600 }))).toBe(true);
    expect(isQuietTime(at("2026-10-27T21:00:00Z"), settings({ quietHoursEnabled: false }))).toBe(false);
    // Samstag 31.10. mittags
    expect(isQuietTime(at("2026-10-31T11:00:00Z"), settings({ quietHoursEnabled: false, quietWeekends: true }))).toBe(true);
    expect(isQuietTime(at("2026-10-30T11:00:00Z"), settings({ quietHoursEnabled: false, quietWeekends: true }))).toBe(false);
  });

  it("Dringendes (Priorität „Dringend“, SLA verletzt) durchbricht die Ruhezeit nur, wenn gewünscht", () => {
    const night = at("2026-10-27T22:00:00Z");
    expect(isUrgent("SLA_BREACHED", "LOW")).toBe(true);
    expect(isUrgent("MENTION", "URGENT")).toBe(true);
    expect(isUrgent("SLA_AT_RISK", "HIGH")).toBe(false);
    expect(quietDecision(night, settings(), "MENTION", "NORMAL")).toEqual({ quiet: true, reason: "Ruhezeit" });
    expect(quietDecision(night, settings(), "MENTION", "URGENT").quiet).toBe(false);
    expect(quietDecision(night, settings({ urgentBypassesQuiet: false }), "SLA_BREACHED", null).quiet).toBe(true);
    expect(quietDecision(night, null, "MENTION", null).quiet).toBe(false);
  });
});

describe("Geräte und E-Mail an Mitarbeiter", () => {
  it("benennt Geräte nach Browser und System", () => {
    expect(deviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1")).toBe("Safari auf iPhone");
    expect(deviceLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0")).toBe("Edge auf Windows");
    expect(deviceLabel("Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Mobile Safari/537.36")).toBe("Chrome auf Android");
    expect(deviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 14.6; rv:132.0) Gecko/20100101 Firefox/132.0")).toBe("Firefox auf Mac");
    expect(deviceLabel(null)).toBe("Unbekanntes Gerät");
  });

  it("E-Mail enthält nur Anlass, Ticketnummer, Betreff und Link – maskiert", () => {
    const mail = staffMailContent({ to: "a@x.example", title: "Erwähnung in einer Notiz", ticket: { number: 1042, subject: "Druck <script>alert(1)</script>" }, url: "/tickets/1042" }, "http://localhost:3000");
    expect(mail.subject).toBe("ServiceDesk: Erwähnung in einer Notiz – #1042 Druck <script>alert(1)</script>");
    expect(mail.bodyHtml).toContain("#1042 Druck &lt;script&gt;alert(1)&lt;/script&gt;");
    expect(mail.bodyHtml).not.toContain("<script>");
    expect(mail.bodyHtml).toMatch(/href="http:\/\/localhost:3000\/tickets\/1042"/);
  });
});
