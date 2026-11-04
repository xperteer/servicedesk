import { describe, expect, it } from "vitest";
import { ValidationError } from "@/lib/errors";
import { avatarUrlOf, MAX_AVATAR_BYTES, uploadAvatar } from "./avatar";

const ctx = { user: { id: "u1", email: "a@example.test", name: "A", role: "AGENT" } } as never;

describe("avatarUrlOf", () => {
  it("liefert nur mit Prüfsumme eine Adresse mit Versionsparameter", () => {
    expect(avatarUrlOf({ id: "u1", avatarSha256: null })).toBeNull();
    expect(avatarUrlOf({ id: "u1", avatarSha256: "abcdef0123456789ffff" })).toBe("/api/v1/users/u1/avatar?v=abcdef0123456789");
    expect(avatarUrlOf({ id: "u1", avatarSha256: "abcdef0123456789ffff" }, "/api/portal/agents")).toBe("/api/portal/agents/u1/avatar?v=abcdef0123456789");
  });
});

describe("uploadAvatar – Prüfung vor dem Speichern", () => {
  it("lehnt zu große Dateien ab", async () => {
    await expect(uploadAvatar(ctx, "u1", Buffer.alloc(MAX_AVATAR_BYTES + 1))).rejects.toBeInstanceOf(ValidationError);
  });
  it("lehnt SVG und beliebige Inhalte ab", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    await expect(uploadAvatar(ctx, "u1", svg)).rejects.toBeInstanceOf(ValidationError);
  });
});
