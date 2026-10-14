import { describe, expect, it } from "vitest";
import { solidPng } from "../../../tests/support/png";
import { logoDomains } from "./fetch";
import { acceptableLogo, acceptableOgImage, logoCandidates, sniffImage } from "./image";
import { isPublicAddress, LogoFetchError, validateFetchUrl } from "./net";
import { logoFieldsOnDomainChange } from "./service";

describe("Logosuche: Zieladressen (SSRF-Schutz)", () => {
  it.each([
    ["10.0.0.1", false],
    ["10.255.255.255", false],
    ["172.16.5.4", false],
    ["172.31.255.255", false],
    ["172.32.0.1", true],
    ["192.168.1.1", false],
    ["127.0.0.1", false],
    ["127.1.2.3", false],
    ["169.254.169.254", false], // Metadatendienst (Azure, AWS, GCP)
    ["100.64.0.1", false], // CGNAT
    ["100.127.255.255", false],
    ["100.128.0.1", true],
    ["0.0.0.0", false],
    ["192.0.2.10", false],
    ["198.18.0.1", false],
    ["224.0.0.1", false],
    ["239.255.255.250", false],
    ["255.255.255.255", false],
    ["8.8.8.8", true],
    ["93.184.216.34", true],
    ["::", false],
    ["::1", false],
    ["fe80::1", false],
    ["fe80::1%eth0", false],
    ["fc00::1", false],
    ["fd12:3456::1", false],
    ["ff02::1", false],
    ["::ffff:127.0.0.1", false], // IPv4 in IPv6
    ["::ffff:7f00:1", false],
    ["::ffff:169.254.169.254", false],
    ["::ffff:10.1.2.3", false],
    ["::ffff:8.8.8.8", true],
    ["64:ff9b::a00:1", false], // NAT64 auf 10.0.0.1
    ["64:ff9b::808:808", true],
    ["2001:db8::1", false],
    ["2001::1", false], // Teredo
    ["2002:a00:1::1", false], // 6to4
    ["2001:4860:4860::8888", true],
    ["2a00:1450:4001:80b::200e", true],
    ["2a01:4f8:c010::1", true],
    ["not-an-ip", false],
    ["1.2.3", false],
    ["1:2:3:4:5:6:7:8:9", false],
  ])("%s → öffentlich: %s", (ip, expected) => {
    expect(isPublicAddress(ip)).toBe(expected);
  });

  it("lässt nur HTTPS auf Port 443 zu öffentlichen Domainnamen zu", () => {
    expect(validateFetchUrl("https://kunde.example/").href).toBe("https://kunde.example/");
    expect(validateFetchUrl("https://Kunde.Example:443/pfad?x=1#frag").href).toBe("https://kunde.example/pfad?x=1");
    for (const bad of [
      "http://kunde.example/",
      "ftp://kunde.example/",
      "file:///etc/passwd",
      "https://kunde.example:8443/",
      "https://user:pass@kunde.example/",
      "https://127.0.0.1/",
      "https://[::1]/",
      "https://2130706433/", // 127.0.0.1 als Zahl
      "https://0x7f.1/",
      "https://localhost/",
      "https://metadata/",
      "https://kunde_x.example/",
      "kein-url",
    ]) {
      expect(() => validateFetchUrl(bad), bad).toThrow(LogoFetchError);
    }
  });

  it("sucht nur auf Kundendomains – nie bei Freemail-Anbietern", () => {
    expect(logoDomains(["gmail.com", "Mueller-Maschinenbau.de", "gmx.de", "web.de", "t-online.de", "hotmail.de", "outlook.com", "mueller-maschinenbau.de", "kaputt_domain.de", "ionos.de"])).toEqual(["mueller-maschinenbau.de"]);
  });
});

describe("Logosuche: Bildformate am Inhalt erkennen", () => {
  const gif = Buffer.concat([Buffer.from("GIF89a", "latin1"), Buffer.from([0x40, 0x00, 0x20, 0x00]), Buffer.alloc(20)]);
  const jpeg = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
    Buffer.alloc(14), // APP0-Inhalt
    Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x60, 0x00, 0x80, 0x03]), // SOF0: Höhe 96, Breite 128
    Buffer.alloc(16),
  ]);
  const webp = (() => {
    const b = Buffer.alloc(40);
    b.write("RIFF", 0, "latin1");
    b.writeUInt32LE(32, 4);
    b.write("WEBP", 8, "latin1");
    b.write("VP8X", 12, "latin1");
    b.writeUIntLE(199, 24, 3);
    b.writeUIntLE(99, 27, 3);
    return b;
  })();
  const ico = (() => {
    const png = solidPng(48, 48);
    const header = Buffer.alloc(6 + 16 * 2);
    header.writeUInt16LE(0, 0);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(2, 4);
    // Eintrag 1: 16 × 16, Eintrag 2: 48 × 48 (beide zeigen auf dieselben Daten)
    for (const [i, size] of [[0, 16], [1, 48]] as const) {
      const e = 6 + i * 16;
      header[e] = size;
      header[e + 1] = size;
      header.writeUInt32LE(png.length, e + 8);
      header.writeUInt32LE(header.length, e + 12);
    }
    return Buffer.concat([header, png]);
  })();

  it("erkennt PNG, GIF, JPEG, WebP und ICO samt Abmessungen", () => {
    expect(sniffImage(solidPng(180, 120))).toEqual({ mime: "image/png", width: 180, height: 120 });
    expect(sniffImage(gif)).toEqual({ mime: "image/gif", width: 64, height: 32 });
    expect(sniffImage(jpeg)).toEqual({ mime: "image/jpeg", width: 128, height: 96 });
    expect(sniffImage(webp)).toEqual({ mime: "image/webp", width: 200, height: 100 });
    expect(sniffImage(ico)).toEqual({ mime: "image/x-icon", width: 48, height: 48 });
  });

  it("lehnt SVG, HTML und beschädigte Dateien ab – unabhängig von Endung oder Content-Type", () => {
    expect(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script></svg>'))).toBeNull();
    expect(sniffImage(Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(sniffImage(Buffer.from("<!doctype html><html><body>Nicht gefunden</body></html>"))).toBeNull();
    expect(sniffImage(Buffer.from("GIF8"))).toBeNull();
    expect(sniffImage(solidPng(10, 10).subarray(0, 20))).toBeNull();
    // ICO, dessen Einträge über das Dateiende hinauszeigen
    const broken = Buffer.from(ico);
    broken.writeUInt32LE(10_000, 6 + 8);
    expect(sniffImage(broken)).toBeNull();
  });

  it("verlangt mindestens 16 Pixel; og:image nur annähernd quadratisch und klein", () => {
    expect(acceptableLogo(sniffImage(solidPng(15, 15)))).toBe(false);
    expect(acceptableLogo(sniffImage(solidPng(16, 16)))).toBe(true);
    expect(acceptableOgImage({ mime: "image/png", width: 1200, height: 630 })).toBe(false);
    expect(acceptableOgImage({ mime: "image/png", width: 2048, height: 2048 })).toBe(false);
    expect(acceptableOgImage({ mime: "image/png", width: 400, height: 380 })).toBe(true);
  });
});

describe("Logosuche: Fundstellen auf der Startseite", () => {
  const page = new URL("https://www.kunde.example/de/start");

  it("bevorzugt Apple-Touch-Icons, dann große PNG-Icons, dann og:image und zuletzt /favicon.ico", () => {
    const html = `<!doctype html><html><head>
      <link rel="icon" href="/favicon-16.png" sizes="16x16" type="image/png">
      <link rel="shortcut icon" href="/favicon.ico">
      <link rel="icon" href="/icon.svg" type="image/svg+xml">
      <link rel="mask-icon" href="/safari.svg">
      <link rel="icon" href="data:image/png;base64,AAAA">
      <link rel="icon" href="/favicon-192.png" sizes="192x192">
      <link rel="apple-touch-icon" href="touch-120.png" sizes="120x120">
      <link rel="apple-touch-icon" href="/touch-180.png" sizes="180x180">
      <link rel="icon" href="http://www.kunde.example/unsicher.png" sizes="256x256">
      <meta property="og:image" content="https://cdn.kunde.example/social.png">
      </head><body><link rel="icon" href="/spaet.png" sizes="32x32"></body></html>`;
    const list = logoCandidates(html, page).map((c) => [c.kind, c.url.href]);
    expect(list).toEqual([
      ["apple-touch-icon", "https://www.kunde.example/touch-180.png"],
      ["apple-touch-icon", "https://www.kunde.example/de/touch-120.png"],
      ["icon", "https://www.kunde.example/favicon-192.png"],
      ["icon", "https://www.kunde.example/spaet.png"],
      ["icon", "https://www.kunde.example/favicon-16.png"],
      ["icon", "https://www.kunde.example/favicon.ico"],
      ["og:image", "https://cdn.kunde.example/social.png"],
    ]);
  });

  it("löst relative Adressen gegen <base href> auf; das Favicon bleibt bei der Seite", () => {
    const html = `<head><base href="https://static.kunde.example/assets/"><link rel="icon" href="logo.png"></head>`;
    expect(logoCandidates(html, page).map((c) => c.url.href)).toEqual(["https://static.kunde.example/assets/logo.png", "https://www.kunde.example/favicon.ico"]);
  });

  it("kommt mit leerem oder kaputtem HTML zurecht", () => {
    expect(logoCandidates("", page).map((c) => c.url.href)).toEqual(["https://www.kunde.example/favicon.ico"]);
    expect(logoCandidates("<link rel=icon href='https://[kaputt/x.png'><link rel=", page).map((c) => c.kind)).toEqual(["favicon.ico"]);
  });
});

describe("Logosuche: Anforderung bei Domainänderungen", () => {
  const now = new Date("2026-10-15T10:00:00Z");
  it("fordert die Suche an, wenn eine neue Kundendomain hinzukommt – nicht bei Freemail, Upload oder nach „Logo entfernen“", () => {
    expect(logoFieldsOnDomainChange(null, ["kunde.example"], now)).toEqual({ logoFetchRequestedAt: now });
    expect(logoFieldsOnDomainChange(null, [], now)).toEqual({});
    expect(logoFieldsOnDomainChange(null, undefined, now)).toEqual({});
    const fetched = { domains: ["kunde.example"], logoSource: "FETCHED" as const, logoAutoFetch: true };
    expect(logoFieldsOnDomainChange(fetched, ["kunde.example"], now)).toEqual({});
    expect(logoFieldsOnDomainChange(fetched, ["kunde.example", "gmail.com"], now)).toEqual({});
    expect(logoFieldsOnDomainChange(fetched, ["kunde.example", "kunde-gruppe.example"], now)).toEqual({ logoFetchRequestedAt: now });
    expect(logoFieldsOnDomainChange({ ...fetched, logoSource: "UPLOADED" }, ["neu.example"], now)).toEqual({});
    expect(logoFieldsOnDomainChange({ ...fetched, logoAutoFetch: false }, ["neu.example"], now)).toEqual({});
  });
});
