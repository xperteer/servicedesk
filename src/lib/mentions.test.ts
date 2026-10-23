import { describe, expect, it } from "vitest";
import { mentionedUserIds, portalMessageHtml, replaceInlineImages, sanitizeEmailHtml, sanitizeRichText } from "./html";
import { filterMentionCandidates } from "./mention-filter";

const ID = "cm5alexdemo0000000000001";
const editorHtml = `<p>Bitte prüfen <span data-type="mention" class="mention" data-id="${ID}" data-label="Alex Demo" data-mention-suggestion-char="@">@Alex Demo</span> danke</p>`;

describe("@Erwähnungen im HTML", () => {
  it("bleiben in internen Notizen als Erwähnung erhalten – ohne Klassen und fremde Attribute", () => {
    expect(sanitizeRichText(editorHtml, { mentions: true })).toBe(`<p>Bitte prüfen <span data-type="mention" data-id="${ID}" data-label="Alex Demo">@Alex Demo</span> danke</p>`);
  });

  it("werden sonst zu Text: öffentliche Antworten, E-Mails, Kundenportal", () => {
    expect(sanitizeRichText(editorHtml)).toBe("<p>Bitte prüfen <span>@Alex Demo</span> danke</p>");
    expect(sanitizeEmailHtml(editorHtml)).not.toContain("data-");
    expect(replaceInlineImages(sanitizeRichText(editorHtml, { mentions: true }))).not.toContain("data-id");
    expect(portalMessageHtml(sanitizeRichText(editorHtml, { mentions: true }), new Set())).not.toContain("data-");
  });

  it("lässt kein Markup über Erwähnungen ein: ungültige Kennungen, Ereignisse, Stile, präparierte Bezeichnungen", () => {
    const evil = `<span data-type="mention" data-id="x&quot; onclick=&quot;alert(1)" onclick="alert(1)" style="color:red">@x</span><span data-type="mention" data-id="${ID}" data-label="&quot;><script>alert(1)</script>">@Böse</span><span data-type="link" data-id="${ID}">kein</span>`;
    const clean = sanitizeRichText(evil, { mentions: true });
    expect(clean).not.toMatch(/onclick|style|<script/);
    expect(clean).toContain(`<span>@x</span>`);
    expect(clean).toContain(`<span>kein</span>`);
    expect(clean).toContain(`data-label="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"`);
  });

  it("liefert die erwähnten Benutzer ohne Doppelte – nur echte Erwähnungen", () => {
    const html = sanitizeRichText(`${editorHtml}<p><span data-type="mention" data-id="cm5kimbeispiel00000000002" data-label="Kim">@Kim</span> und nochmal <span data-type="mention" data-id="${ID}" data-label="Alex Demo">@Alex Demo</span></p>`, { mentions: true });
    expect(mentionedUserIds(html)).toEqual([ID, "cm5kimbeispiel00000000002"]);
    expect(mentionedUserIds(sanitizeRichText(editorHtml))).toEqual([]);
    expect(mentionedUserIds("<p>@Alex Demo als Text</p>")).toEqual([]);
  });

  it("Auswahl nach „@“: Namensanfang vor Treffern im Wort, höchstens acht", () => {
    const people = [
      { id: "1", name: "Alex Demo", email: "alex@xperteer.example" },
      { id: "2", name: "Kim Beispiel", email: "kim@xperteer.example" },
      { id: "3", name: "Sandra Alexander", email: "s.alexander@xperteer.example" },
      { id: "4", name: "Malex Test", email: "m@xperteer.example" },
    ];
    expect(filterMentionCandidates(people, "alex").map((p) => p.id)).toEqual(["1", "3", "4"]);
    expect(filterMentionCandidates(people, "KIM").map((p) => p.id)).toEqual(["2"]);
    expect(filterMentionCandidates(people, "")).toHaveLength(4);
    expect(filterMentionCandidates(Array.from({ length: 20 }, (_, i) => ({ id: String(i), name: `Person ${i}`, email: `p${i}@x.example` })), "p")).toHaveLength(8);
  });
});
