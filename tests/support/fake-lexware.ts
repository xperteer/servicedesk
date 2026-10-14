import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Nachbau der Public API von Lexware Office – AUSSCHLIESSLICH für Tests. Der Produktivcode spricht immer mit
 * https://api.lexware.io; in Tests zeigt LEXWARE_API_BASE_URL auf diesen Server.
 *
 * Nachgebildetes Verhalten (laut developers.lexware.io):
 *  - `Authorization: Bearer <Schlüssel>`, sonst 401;
 *  - `GET /v1/profile` mit `organizationId` und `companyName`;
 *  - `GET /v1/contacts?customer=true&page=N&size=M` (Seiten ab 0, `size` höchstens 250) mit `content`, `first`,
 *    `last`, `totalPages`, `totalElements`, `numberOfElements`, `size`, `number`; ohne `archived` werden
 *    archivierte und nicht archivierte Kontakte geliefert;
 *  - Fehlereinspeisung: 429 (mit oder ohne Retry-After), 401, 5xx.
 * Zusätzlich lässt sich die Seitengröße künstlich verkleinern (`maxPageSize`), um mehrere Seiten zu erzeugen.
 */

export type FakeContact = Record<string, unknown> & { id: string };
type Failure = { path: RegExp; status: number; times: number; retryAfter?: string };

export class FakeLexware {
  apiKey = "lexware-test-schluessel-ABCD1234";
  companyName = "xperteer GmbH (Testmandant)";
  contacts: FakeContact[] = [];
  /** Liefert höchstens so viele Kontakte je Seite, auch wenn mehr angefragt sind. */
  maxPageSize = 250;
  readonly requests: { method: string; path: string; at: number; authorization: string | null; accept: string | null }[] = [];
  private failures: Failure[] = [];
  private server: Server | undefined;
  private port = 0;

  async start(port = 0): Promise<void> {
    this.server = createServer((req, res) => {
      try {
        this.handle(req, res);
      } catch (err) {
        this.json(res, 500, { message: err instanceof Error ? err.message : String(err) });
      }
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(port, "127.0.0.1", () => resolve());
    });
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  get origin(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  reset(): void {
    this.contacts = [];
    this.maxPageSize = 250;
    this.failures = [];
    this.requests.length = 0;
    this.apiKey = "lexware-test-schluessel-ABCD1234";
  }

  /** Die nächsten `times` Anfragen auf passende Pfade scheitern mit `status`. */
  failNext(failure: { path: RegExp | string; status: number; times?: number; retryAfter?: string }): void {
    this.failures.push({ path: typeof failure.path === "string" ? new RegExp(failure.path) : failure.path, status: failure.status, times: failure.times ?? 1, retryAfter: failure.retryAfter });
  }

  private json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
    const payload = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(payload), ...headers });
    res.end(payload);
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url ?? "/", this.origin);
    this.requests.push({ method: req.method ?? "GET", path: url.pathname + url.search, at: Date.now(), authorization: req.headers.authorization ?? null, accept: req.headers.accept ?? null });
    const failure = this.failures.find((f) => f.times > 0 && f.path.test(url.pathname + url.search));
    if (failure) {
      failure.times--;
      return this.json(res, failure.status, { status: failure.status, error: "Fehler aus dem Test", message: "Eingespeist" }, failure.retryAfter ? { "retry-after": failure.retryAfter } : {});
    }
    if (req.method !== "GET") return this.json(res, 405, { message: "Method Not Allowed" });
    if (req.headers.authorization !== `Bearer ${this.apiKey}`) return this.json(res, 401, { message: "Unauthorized" });

    if (url.pathname === "/v1/profile") {
      return this.json(res, 200, { organizationId: "aa93e8a8-2aa3-470b-b914-caad8a255dd8", companyName: this.companyName, created: { userId: randomUUID(), userName: "Test", userEmail: "test@example.com", date: "2024-01-01T00:00:00.000+01:00" }, taxType: "net", smallBusiness: false });
    }
    if (url.pathname === "/v1/contacts") {
      const page = Number(url.searchParams.get("page") ?? 0);
      const size = Number(url.searchParams.get("size") ?? 25);
      if (!Number.isInteger(page) || page < 0 || !Number.isInteger(size) || size < 1 || size > 250) return this.json(res, 400, { message: "Ungültige Seitenangabe" });
      const customerOnly = url.searchParams.get("customer") === "true";
      const all = this.contacts.filter((c) => !customerOnly || Boolean((c.roles as { customer?: unknown } | undefined)?.customer));
      const effective = Math.min(size, this.maxPageSize);
      const totalPages = Math.ceil(all.length / effective);
      const content = all.slice(page * effective, page * effective + effective);
      return this.json(res, 200, {
        content,
        first: page === 0,
        last: page >= totalPages - 1,
        totalPages,
        totalElements: all.length,
        numberOfElements: content.length,
        size: effective,
        number: page,
        sort: [{ property: "name", direction: "ASC", ignoreCase: false, nullHandling: "NATIVE", ascending: true }],
      });
    }
    return this.json(res, 404, { message: "Not Found" });
  }
}

let counter = 0;
/** Eindeutige, gültige Kennung im Format von Lexware (UUID). */
export const lexwareId = () => randomUUID();

/** Firmenkontakt mit Kundenrolle im Format der API. */
export function companyContact(input: {
  id?: string;
  name: string;
  number?: number;
  version?: number;
  archived?: boolean;
  emails?: { business?: string[]; office?: string[]; private?: string[]; other?: string[] };
  persons?: { firstName?: string; lastName?: string; emailAddress?: string; phoneNumber?: string; primary?: boolean; salutation?: string }[];
  billing?: { supplement?: string; street?: string; zip?: string; city?: string; countryCode?: string };
  phone?: string;
  note?: string;
}): FakeContact {
  counter++;
  return {
    id: input.id ?? lexwareId(),
    organizationId: "aa93e8a8-2aa3-470b-b914-caad8a255dd8",
    version: input.version ?? 1,
    roles: { customer: { number: input.number ?? 10000 + counter } },
    company: {
      name: input.name,
      taxNumber: "12345/12345",
      allowTaxFreeInvoices: false,
      contactPersons: (input.persons ?? []).map((p) => ({ salutation: p.salutation ?? "Frau", firstName: p.firstName, lastName: p.lastName, primary: p.primary ?? false, emailAddress: p.emailAddress, phoneNumber: p.phoneNumber })),
    },
    addresses: input.billing ? { billing: [{ countryCode: "DE", ...input.billing }] } : {},
    emailAddresses: input.emails ?? {},
    phoneNumbers: input.phone ? { business: [input.phone] } : {},
    note: input.note ?? "Interne Notiz aus Lexware – wird nicht übernommen",
    archived: input.archived ?? false,
  };
}

/** Privatperson mit Kundenrolle. */
export function personContact(input: { id?: string; firstName: string; lastName: string; email?: string }): FakeContact {
  return {
    id: input.id ?? lexwareId(),
    version: 1,
    roles: { customer: { number: 20000 + ++counter } },
    person: { salutation: "Herr", firstName: input.firstName, lastName: input.lastName },
    emailAddresses: input.email ? { private: [input.email] } : {},
    archived: false,
  };
}

/** Kontakt nur mit Lieferantenrolle (erscheint bei `customer=true` nicht). */
export function vendorContact(name: string): FakeContact {
  return { id: lexwareId(), version: 1, roles: { vendor: { number: 70000 + ++counter } }, company: { name }, archived: false };
}
