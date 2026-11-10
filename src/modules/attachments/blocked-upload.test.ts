import { describe, expect, it } from "vitest";
import { RateLimiter } from "@/lib/rate-limit";
import { blockedUploadReason } from "./service";

describe("Kundenportal: gesperrte Dateitypen", () => {
  it("lehnt Programme, Skripte und Verknüpfungen nach der letzten Endung ab", () => {
    for (const name of ["setup.exe", "Rechnung.PDF.EXE", "start.bat", "x.ps1", "makro.vbs", "link.lnk", "tool.jar", "paket.msi", "abbild.iso"]) expect(blockedUploadReason(name, "application/octet-stream"), name).not.toBeNull();
  });
  it("lässt übliche Dateien zu – auch mit Punkten im Namen", () => {
    for (const name of ["fehler.log", "angebot.firma.com.pdf", "export.v2.xlsx", "bild.png", "archiv.zip", "abfrage.sql", "ohne-endung", "b1.app.config.xml"]) expect(blockedUploadReason(name, "application/octet-stream"), name).toBeNull();
  });
  it("erkennt umbenannte Programme am Inhalt", () => {
    expect(blockedUploadReason("protokoll.txt", "application/x-msdownload")).toContain("ausführbares Programm");
    expect(blockedUploadReason("bericht.pdf", "application/pdf")).toBeNull();
  });
});

describe("Ratenbegrenzung", () => {
  it("limited() fragt ab, ohne zu zählen", () => {
    const limiter = new RateLimiter(2, 1000);
    expect(limiter.limited("a", 0)).toBe(false);
    expect(limiter.take("a", 0)).toBe(true);
    expect(limiter.limited("a", 1)).toBe(false);
    expect(limiter.take("a", 1)).toBe(true);
    expect(limiter.limited("a", 2)).toBe(true);
    expect(limiter.take("a", 2)).toBe(false);
    // Nach dem Fenster wieder frei.
    expect(limiter.limited("a", 1500)).toBe(false);
  });
});
