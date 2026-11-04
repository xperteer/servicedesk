import { describe, expect, it } from "vitest";
import { supportFacts } from "./installed-base";
import type { Inventory } from "./schemas";

const inv = (software: { name: string; version?: string; publisher?: string }[], extra: Partial<Inventory> = {}): Inventory =>
  ({ collectedAt: "2026-11-04T20:00:00.000Z", hostname: "SRV", os: { name: "Windows Server 2022 Standard", version: "21H2", build: "20348", arch: "amd64" }, cpuCount: 4, disks: [], services: [], software: software.map((s) => ({ version: undefined, publisher: undefined, ...s })), ...extra }) as Inventory;

describe("Installed Base: Support-Angaben aus der Diagnose", () => {
  it("erkennt SAP Business One (Server vor Client), SQL Server ohne Werkzeuge, Crystal und TeamViewer", () => {
    const facts = supportFacts(
      inv(
        [
          { name: "SAP Business One Client (64-bit)", version: "10.00.250" },
          { name: "SAP Business One Server", version: "10.00.250" },
          { name: "Microsoft SQL Server 2019 (64-bit)", version: "15.0.2000.5" },
          { name: "Microsoft SQL Server Management Studio - 19.1", version: "19.1.56.0" },
          { name: "Microsoft SQL Server 2012 Native Client", version: "11.4.7462.6" },
          { name: "SAP Crystal Reports runtime engine for .NET Framework (64-bit)", version: "13.0.34.4" },
        ],
        { teamViewer: { id: "123456789", version: undefined } },
      ),
    );
    expect(facts.sapB1).toEqual({ name: "SAP Business One Server", version: "10.00.250" });
    expect(facts.sqlServer).toEqual({ name: "Microsoft SQL Server 2019 (64-bit)", version: "15.0.2000.5" });
    expect(facts.crystal?.version).toBe("13.0.34.4");
    expect(facts.os).toBe("Windows Server 2022 Standard 21H2 Build 20348");
    expect(facts.teamViewerId).toBe("123456789");
    expect(facts.hana).toBeNull();
  });

  it("erkennt SAP HANA unter Linux mit Version aus dem Manifest", () => {
    const facts = supportFacts(inv([{ name: "SAP HANA NDB (HDB00)", version: "2.00.059.08.1680000000", publisher: "SAP" }]));
    expect(facts.hana).toEqual({ name: "SAP HANA NDB (HDB00)", version: "2.00.059.08.1680000000" });
    expect(facts.sapB1).toBeNull();
  });
});
