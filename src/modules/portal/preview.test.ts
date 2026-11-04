import { describe, expect, it } from "vitest";
import { previewResponse } from "./preview";

describe("Portal-Vorschau", () => {
  it("lenkt Anhänge und Profilbilder auf die Schnittstellen der Mitarbeiter um und speichert nichts zwischen", async () => {
    const res = previewResponse({
      bodyHtml: '<p><img src="/api/portal/attachments/a1?inline=1" alt="x"></p>',
      authorAvatarUrl: "/api/portal/agents/u1/avatar?v=abc",
    });
    expect(res.headers.get("cache-control")).toContain("no-store");
    const json = (await res.json()) as { bodyHtml: string; authorAvatarUrl: string };
    expect(json.bodyHtml).toContain("/api/v1/attachments/a1?inline=1");
    expect(json.authorAvatarUrl).toBe("/api/v1/users/u1/avatar?v=abc");
  });
});
