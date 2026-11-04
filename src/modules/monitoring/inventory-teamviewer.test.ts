import { describe, expect, it } from "vitest";
import { inventorySchema } from "./schemas";

const base = { collectedAt: "2026-11-04T20:00:00.000Z", hostname: "SRV-B1", os: { name: "Windows Server 2022", arch: "amd64" }, cpuCount: 4, disks: [], services: [], software: [] };

describe("Systemdiagnose: TeamViewer", () => {
  it("übernimmt eine gültige ID mit Version", () => {
    const parsed = inventorySchema.parse({ ...base, teamViewer: { id: "123456789", version: "15.47.3" } });
    expect(parsed.teamViewer).toEqual({ id: "123456789", version: "15.47.3" });
  });
  it("lehnt ungültige IDs ab und erlaubt Diagnosen ohne TeamViewer (ältere Agenten)", () => {
    expect(inventorySchema.safeParse({ ...base, teamViewer: { id: "12ab" } }).success).toBe(false);
    expect(inventorySchema.parse(base).teamViewer).toBeUndefined();
  });
});
