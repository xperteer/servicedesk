import { describe, expect, it } from "vitest";
import { formatAddress, parseRecipientInput, pendingMailPollInterval, summarizeRecipients, validateRecipients } from "./mail-ui";

describe("Empfängereingabe", () => {
  it("zerlegt einzelne Adressen, „Name <adresse>“ und eingefügte Listen", () => {
    expect(parseRecipientInput("Anna.Albrecht@Firma.example")).toEqual({ valid: [{ address: "anna.albrecht@firma.example", name: null }], invalid: [] });
    expect(parseRecipientInput("Anna Albrecht <anna@firma.example>; b@firma.example,\n c@firma.example d@firma.example").valid.map((v) => v.address)).toEqual(["anna@firma.example", "b@firma.example", "c@firma.example", "d@firma.example"]);
    expect(parseRecipientInput("Anna Albrecht <anna@firma.example>").valid[0]).toEqual({ address: "anna@firma.example", name: "Anna Albrecht" });
  });

  it("meldet Ungültiges, ohne Gültiges zu verlieren, und entfernt Doppelte", () => {
    const result = parseRecipientInput("a@firma.example, kaputt, a@FIRMA.example, auch kaputt@");
    expect(result.valid.map((v) => v.address)).toEqual(["a@firma.example"]);
    expect(result.invalid).toEqual(["kaputt", "auch", "kaputt@"]);
    expect(parseRecipientInput("   ")).toEqual({ valid: [], invalid: [] });
  });
});

describe("Prüfung der Empfänger (wie auf dem Server)", () => {
  const options = { mailbox: "support@xperteer.example", limits: { to: 2, cc: 2 } };

  it("verlangt einen Empfänger und lehnt das Support-Postfach ab", () => {
    expect(validateRecipients({ to: [], cc: ["a@x.example"] }, options)).toContain("fehlt ein Empfänger");
    expect(validateRecipients({ to: ["support@xperteer.example"], cc: [] }, options)).toContain("Support-Postfach");
    expect(validateRecipients({ to: ["a@x.example"], cc: ["kaputt"] }, options)).toContain("keine gültige E-Mail-Adresse");
    expect(validateRecipients({ to: ["a@x.example"], cc: ["b@x.example"] }, options)).toBeNull();
  });

  it("beachtet die Obergrenzen; eine Adresse aus „An“ zählt in „CC“ nicht", () => {
    expect(validateRecipients({ to: ["a@x.example", "b@x.example", "c@x.example"], cc: [] }, options)).toContain("Höchstens 2 Empfänger im Feld „An“");
    expect(validateRecipients({ to: ["a@x.example"], cc: ["b@x.example", "c@x.example", "d@x.example"] }, options)).toContain("Höchstens 2 Empfänger im Feld „CC“");
    expect(validateRecipients({ to: ["a@x.example"], cc: ["a@x.example", "b@x.example", "c@x.example"] }, options)).toBeNull();
  });
});

describe("Darstellung", () => {
  it("fasst Empfängerlisten zusammen", () => {
    expect(summarizeRecipients([])).toBe("");
    expect(summarizeRecipients([{ address: "a@x.example" }])).toBe("a@x.example");
    expect(summarizeRecipients(["a@x.example", "b@x.example"])).toBe("a@x.example und b@x.example");
    expect(summarizeRecipients(["a@x.example", "b@x.example", "c@x.example"])).toBe("a@x.example und 2 weitere");
    expect(formatAddress({ address: "a@x.example", name: "Anna" })).toBe("Anna <a@x.example>");
    expect(formatAddress({ address: "a@x.example", name: null })).toBe("a@x.example");
  });
});

describe("Aktualisierung, solange eine E-Mail unterwegs ist", () => {
  const now = Date.parse("2030-01-10T10:00:00Z");
  const at = (secondsAgo: number) => new Date(now - secondsAgo * 1000).toISOString();
  const comment = (status: string, createdSecondsAgo: number, nextAttemptAt: string | null = null) => ({ createdAt: at(createdSecondsAgo), mail: { direction: "OUTBOUND", status, nextAttemptAt } });

  it("ruht, wenn nichts wartet oder gesendet wird", () => {
    expect(pendingMailPollInterval([], now)).toBeNull();
    expect(pendingMailPollInterval([{ createdAt: at(5), mail: null }, comment("SENT", 5), comment("FAILED", 5), { createdAt: at(5), mail: { direction: "INBOUND" } }], now)).toBeNull();
  });

  it("sieht zuerst in kurzen, dann in wachsenden Abständen nach", () => {
    expect(pendingMailPollInterval([comment("QUEUED", 3)], now)).toBe(2_000);
    expect(pendingMailPollInterval([comment("SENDING", 30)], now)).toBe(5_000);
    expect(pendingMailPollInterval([comment("QUEUED", 120)], now)).toBe(15_000);
    expect(pendingMailPollInterval([comment("QUEUED", 3600)], now)).toBe(60_000);
  });

  it("richtet sich nach dem nächsten automatischen Versuch und nimmt den kürzesten Abstand", () => {
    // Nächster Versuch in 20 Sekunden: kurz danach wieder nachsehen.
    expect(pendingMailPollInterval([comment("QUEUED", 600, at(-20))], now)).toBe(23_000);
    // Nächster Versuch erst in einer Stunde: höchstens einmal je Minute.
    expect(pendingMailPollInterval([comment("QUEUED", 600, at(-3600))], now)).toBe(60_000);
    // Erneut gesendet (Versuch gerade fällig) bei einer alten Antwort: wieder in kurzen Abständen.
    expect(pendingMailPollInterval([comment("QUEUED", 86_400, at(2)), comment("QUEUED", 3600)], now)).toBe(2_000);
  });
});
