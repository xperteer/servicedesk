import { describe, expect, it } from "vitest";
import { isNewerVersion, personalAgentFileName, resolveAgentDownload, updateOfferFor, type AgentManifest } from "./agent-files";
import { enrollKeyHash, enrollmentCodeHash, newEnrollKey, normalizeEnrollKey } from "./tokens";

const manifest: AgentManifest = {
  version: "1.3.0",
  files: {
    "xperteer-agent.exe": { sha256: "a".repeat(64), size: 100 },
    "xperteer-agent-linux-amd64": { sha256: "b".repeat(64), size: 200 },
  },
};

describe("Agent-Dateien", () => {
  it("vergleicht Versionen als Zahlen; Unbekanntes gilt nie als veraltet", () => {
    expect(isNewerVersion("1.2.0", "1.3.0")).toBe(true);
    expect(isNewerVersion("1.9.0", "1.10.0")).toBe(true);
    expect(isNewerVersion("1.3.0", "1.3.0")).toBe(false);
    expect(isNewerVersion("1.4.0", "1.3.0")).toBe(false);
    expect(isNewerVersion("dev", "1.3.0")).toBe(false);
    expect(isNewerVersion(null, "1.3.0")).toBe(false);
  });

  it("bietet die Datei für das gemeldete System an", () => {
    expect(updateOfferFor(manifest, "windows/amd64")).toEqual({ version: "1.3.0", path: "download/xperteer-agent.exe", sha256: "a".repeat(64), size: 100 });
    expect(updateOfferFor(manifest, "linux/amd64")?.path).toBe("download/xperteer-agent-linux-amd64");
    expect(updateOfferFor(manifest, "linux/arm64")).toBeNull();
    expect(updateOfferFor(manifest, "Windows Server 2019")).toBeNull();
    expect(updateOfferFor(manifest, null)).toBeNull();
    expect(updateOfferFor(null, "windows/amd64")).toBeNull();
  });

  it("baut den persönlichen Dateinamen nur für https auf dem Standardport", () => {
    expect(personalAgentFileName("https://servicedesk.xperteer.com", "k7qm-2xpa-9dht-b4ws")).toBe("xperteer-agent--servicedesk.xperteer.com--K7QM-2XPA-9DHT-B4WS.exe");
    expect(personalAgentFileName("https://servicedesk.xperteer.com/", "K7QM-2XPA-9DHT")).toBe("xperteer-agent--servicedesk.xperteer.com--K7QM-2XPA-9DHT.exe");
    expect(personalAgentFileName("http://localhost:3000", "K7QM-2XPA-9DHT")).toBeNull();
    expect(personalAgentFileName("https://sd.example.de:8443", "K7QM-2XPA-9DHT")).toBeNull();
    expect(personalAgentFileName("https://sd.example.de/pfad", "K7QM-2XPA-9DHT")).toBeNull();
    expect(personalAgentFileName("https://sd.example.de", "../../x")).toBeNull();
  });

  it("löst Downloads nur auf Dateien aus dem Manifest auf", () => {
    expect(resolveAgentDownload(manifest, "xperteer-agent.exe")).toEqual({ file: "xperteer-agent.exe", downloadName: "xperteer-agent.exe" });
    const personal = "xperteer-agent--sd.example.de--K7QM-2XPA-9DHT-B4WS.exe";
    expect(resolveAgentDownload(manifest, personal)).toEqual({ file: "xperteer-agent.exe", downloadName: personal });
    for (const bad of ["manifest.json", "../manifest.json", "xperteer-agent-linux-arm64", "xperteer-agent--sd.example.de--K7QM.exe", 'xperteer-agent--sd.example.de--K7QM-2XPA-9DHT".exe', "__proto__", "constructor"]) {
      expect(resolveAgentDownload(manifest, bad), bad).toBeNull();
    }
    expect(resolveAgentDownload(null, "xperteer-agent.exe")).toBeNull();
  });
});

describe("Einrichtungsschlüssel je Kunde", () => {
  it("16 Zeichen, tolerante Eingabe, vom einmaligen Code unterscheidbar", () => {
    const keys = new Set(Array.from({ length: 200 }, () => newEnrollKey()));
    expect(keys.size).toBe(200);
    for (const key of keys) expect(key).toMatch(/^[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){3}$/);
    expect(normalizeEnrollKey("k7qm 2xpa 9dht b4ws")).toBe("K7QM-2XPA-9DHT-B4WS");
    expect(normalizeEnrollKey("K7QM-2XPA-9DHT")).toBeNull();
    expect(enrollKeyHash("k7qm2xpa9dhtb4ws")).toBe(enrollKeyHash("K7QM-2XPA-9DHT-B4WS"));
    expect(enrollKeyHash("K7QM-2XPA-9DHT")).toBeNull();
    expect(enrollmentCodeHash("K7QM-2XPA-9DHT-B4WS")).toBeNull();
  });
});
