import { createDecipheriv, createECDH, hkdfSync, randomBytes, type ECDH } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Nachbau eines Web-Push-Dienstes (wie FCM, Mozilla, Apple) – AUSSCHLIESSLICH für Tests. Er nimmt verschlüsselte
 * Nachrichten an (RFC 8030), prüft die VAPID-Kopfzeile (RFC 8292) und kann sie mit dem Schlüssel des „Browsers“
 * entschlüsseln (RFC 8291, aes128gcm nach RFC 8188) – so prüfen die Tests den tatsächlich zugestellten Inhalt.
 * In der Anwendung sind solche Adressen nur außerhalb der Produktion erlaubt (localhost).
 */

export type ReceivedPush = { device: string; headers: IncomingMessage["headers"]; body: Buffer };

/** Ein simulierter Browser: Schlüsselpaar und Geheimnis wie aus `pushManager.subscribe`. */
export type FakeDevice = { id: string; endpoint: string; keys: { p256dh: string; auth: string }; ecdh: ECDH; authSecret: Buffer };

export class FakePushService {
  readonly received: ReceivedPush[] = [];
  /** Antwortstatus je Gerät (Standard 201 Created); 410 = Abonnement abgelaufen. */
  readonly statusFor = new Map<string, number>();
  private server: Server | undefined;
  private port = 0;

  async start(): Promise<void> {
    this.server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const device = decodeURIComponent((req.url ?? "").replace(/^\/push\//, ""));
      if (req.method !== "POST" || !req.url?.startsWith("/push/")) {
        res.writeHead(404).end();
        return;
      }
      // VAPID: „vapid t=<JWT>, k=<öffentlicher Schlüssel>“ – ohne gültige Form lehnt ein echter Dienst ab.
      if (!/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]{87}$/.test(req.headers.authorization ?? "") || req.headers["content-encoding"] !== "aes128gcm" || !req.headers.ttl) {
        res.writeHead(400).end("invalid push request");
        return;
      }
      this.received.push({ device, headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(this.statusFor.get(device) ?? 201).end();
    });
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
    this.port = (this.server!.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  /** Neues Gerät mit eigener Push-Adresse bei diesem Dienst. */
  device(id = randomBytes(6).toString("hex")): FakeDevice {
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    const authSecret = randomBytes(16);
    return { id, endpoint: `http://127.0.0.1:${this.port}/push/${id}`, keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: authSecret.toString("base64url") }, ecdh, authSecret };
  }

  /** Entschlüsselt eine empfangene Nachricht mit dem Schlüssel des Geräts (RFC 8291). */
  decrypt(push: ReceivedPush, device: FakeDevice): unknown {
    const body = push.body;
    const salt = body.subarray(0, 16);
    const idLength = body.readUInt8(20);
    const senderPublic = body.subarray(21, 21 + idLength);
    const ciphertext = body.subarray(21 + idLength);
    const shared = device.ecdh.computeSecret(senderPublic);
    const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), device.ecdh.getPublicKey(), senderPublic]);
    const ikm = Buffer.from(hkdfSync("sha256", shared, device.authSecret, keyInfo, 32));
    const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
    const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
    const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
    decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
    const plain = Buffer.concat([decipher.update(ciphertext.subarray(0, ciphertext.length - 16)), decipher.final()]);
    // Letzter Datensatz: Inhalt, dann 0x02 und Auffüllung mit Nullen.
    let end = plain.length - 1;
    while (end > 0 && plain[end] === 0) end--;
    return JSON.parse(plain.subarray(0, end).toString("utf8"));
  }

  for(device: FakeDevice): ReceivedPush[] {
    return this.received.filter((r) => r.device === device.id);
  }
}

/** Ein festes VAPID-Paar für Tests (P-256, Base64url). */
export function vapidTestKeys(): { WEB_PUSH_VAPID_PUBLIC_KEY: string; WEB_PUSH_VAPID_PRIVATE_KEY: string; WEB_PUSH_SUBJECT: string } {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { WEB_PUSH_VAPID_PUBLIC_KEY: ecdh.getPublicKey().toString("base64url"), WEB_PUSH_VAPID_PRIVATE_KEY: Buffer.concat([Buffer.alloc(32 - ecdh.getPrivateKey().length), ecdh.getPrivateKey()]).toString("base64url"), WEB_PUSH_SUBJECT: "mailto:it@xperteer.example" };
}
