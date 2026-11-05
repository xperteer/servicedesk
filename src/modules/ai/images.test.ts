import { describe, expect, it } from "vitest";
import { toAzureChatRequest } from "./azure-chat";

describe("Bilder im KI-Aufruf (Texterkennung)", () => {
  it("schickt Bilder an Azure als data-URL vor dem Text", () => {
    const req = toAzureChatRequest({ model: "gpt", system: "s", user: "Erkenne den Text", maxTokens: 100, images: [{ mediaType: "image/png", data: "QUJD" }] });
    const user = req.messages[1] as { role: string; content: { type: string; image_url?: { url: string }; text?: string }[] };
    expect(user.content[0]).toEqual({ type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } });
    expect(user.content[1]).toEqual({ type: "text", text: "Erkenne den Text" });
  });
  it("bleibt ohne Bilder beim einfachen Text", () => {
    const req = toAzureChatRequest({ model: "gpt", system: "s", user: "Hallo", maxTokens: 100 });
    expect(req.messages[1]).toEqual({ role: "user", content: "Hallo" });
  });
});
