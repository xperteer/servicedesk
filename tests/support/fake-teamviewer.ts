import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Nachbau der Web API von TeamViewer – AUSSCHLIESSLICH für Tests. Der Produktivcode spricht immer mit
 * https://webapi.teamviewer.com; in Tests zeigt TEAMVIEWER_API_BASE_URL auf diesen Server.
 *
 * Nachgebildet: `Authorization: Bearer <Token>` (sonst 401), `GET /api/v1/ping`, `GET /api/v1/users?email=`,
 * `POST/GET/PUT /api/v1/sessions[/{code}]`, `GET /api/v1/reports/connections?session_code=`; Fehlereinspeisung je Pfad.
 */

export type FakeSession = {
  code: string;
  state: "Open" | "Closed";
  groupname: string;
  description: string;
  end_customer?: { name?: string; email?: string };
  assigned_userid?: string;
  created_at: string;
  valid_until: string;
};
export type FakeConnection = {
  /** Fehlt bei Direktverbindungen (ohne Servicefall). */
  session_code?: string;
  start_date: string;
  end_date?: string;
  id?: string;
  userid?: string;
  username?: string;
  deviceid?: string;
  devicename?: string;
  groupname?: string;
  notes?: string;
};
export type FakeDevice = { device_id: string; remotecontrol_id: string; alias?: string };
type Failure = { path: RegExp; status: number; times: number };

export class FakeTeamViewer {
  token = "tv-test-token-12345678-WXYZ";
  users: { id: string; email: string; name: string; active?: boolean }[] = [];
  sessions: FakeSession[] = [];
  connections: FakeConnection[] = [];
  /** false: Verbindungsberichte antworten mit 403 (Lizenz ohne Berichte). */
  reportsAllowed = true;
  devices: FakeDevice[] = [];
  /** false: Computerliste antwortet mit 403 (Recht fehlt). */
  devicesAllowed = true;
  readonly requests: { method: string; path: string; body: unknown }[] = [];
  private failures: Failure[] = [];
  private counter = 100;
  private server: Server | undefined;
  private port = 0;

  async start(port = 0): Promise<void> {
    this.server = createServer((req, res) => {
      void this.handle(req, res).catch((err: unknown) =>
        this.json(res, 500, {
          error: err instanceof Error ? err.message : String(err),
        }),
      );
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
    this.token = "tv-test-token-12345678-WXYZ";
    this.users = [];
    this.sessions = [];
    this.connections = [];
    this.reportsAllowed = true;
    this.devices = [];
    this.devicesAllowed = true;
    this.failures = [];
    this.requests.length = 0;
  }

  failNext(failure: { path: RegExp | string; status: number; times?: number }): void {
    this.failures.push({
      path: typeof failure.path === "string" ? new RegExp(failure.path) : failure.path,
      status: failure.status,
      times: failure.times ?? 1,
    });
  }

  private json(res: ServerResponse, status: number, body?: unknown): void {
    if (body === undefined) {
      res.writeHead(status);
      res.end();
      return;
    }
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      "content-type": "application/json",
      "content-length": Buffer.byteLength(payload),
    });
    res.end(payload);
  }

  private view(s: FakeSession) {
    const n = s.code.replace(/-/g, "");
    return {
      ...s,
      supporter_link: `https://start.teamviewer.example/m${n}/`,
      end_customer_link: `https://get.teamviewer.example/s${n}`,
      webclient_supporter_link: `https://login.teamviewer.example/ConnectToSession/Index/${n}`,
    };
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", this.origin);
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : undefined;
    const path = url.pathname + url.search;
    this.requests.push({ method: req.method ?? "GET", path, body });
    const failure = this.failures.find((f) => f.times > 0 && f.path.test(`${req.method} ${path}`));
    if (failure) {
      failure.times--;
      return this.json(res, failure.status, {
        error: "injected",
        error_description: "Fehlereinspeisung",
        error_code: failure.status,
      });
    }
    if (req.headers.authorization !== `Bearer ${this.token}`)
      return this.json(res, 401, {
        error: "invalid_token",
        error_description: "The access token is invalid.",
        error_code: 1,
      });

    const route = `${req.method} ${url.pathname}`;
    if (route === "GET /api/v1/ping") return this.json(res, 200, { token_valid: true });
    if (route === "GET /api/v1/users") {
      const q = (url.searchParams.get("email") ?? "").toLowerCase();
      return this.json(res, 200, {
        users: this.users.filter((u) => u.email.toLowerCase().includes(q)).map((u) => ({ ...u, active: u.active ?? true })),
      });
    }
    if (route === "POST /api/v1/sessions") {
      const b = body ?? {};
      if (typeof b.groupname !== "string" && typeof b.groupid !== "string")
        return this.json(res, 400, {
          error: "invalid_request",
          error_description: "groupid or groupname required",
        });
      if (b.assigned_userid && !this.users.some((u) => u.id === b.assigned_userid))
        return this.json(res, 400, {
          error: "invalid_request",
          error_description: "unknown user",
        });
      this.counter++;
      const session: FakeSession = {
        code: `s${String(this.counter % 100).padStart(2, "0")}-${String(this.counter % 1000).padStart(3, "0")}-${String((this.counter * 7) % 1000).padStart(3, "0")}`,
        state: "Open",
        groupname: String(b.groupname),
        description: String(b.description ?? ""),
        end_customer: b.end_customer as FakeSession["end_customer"],
        assigned_userid: b.assigned_userid as string | undefined,
        created_at: new Date().toISOString(),
        valid_until: new Date(Date.now() + 24 * 3600_000).toISOString(),
      };
      this.sessions.push(session);
      return this.json(res, 200, this.view(session));
    }
    const m = /^\/api\/v1\/sessions\/([A-Za-z0-9-]+)$/.exec(url.pathname);
    if (m) {
      const s = this.sessions.find((x) => x.code === m[1]);
      if (!s) return this.json(res, 404, { error: "not_found" });
      if (req.method === "GET") return this.json(res, 200, { sessions: [this.view(s)] });
      if (req.method === "PUT") {
        if (typeof body?.state === "string") s.state = body.state.toLowerCase() === "closed" ? "Closed" : "Open";
        return this.json(res, 204);
      }
    }
    if (route === "GET /api/v1/reports/connections") {
      if (!this.reportsAllowed) return this.json(res, 403, { error: "insufficient_rights" });
      const code = url.searchParams.get("session_code");
      return this.json(res, 200, {
        records: this.connections.filter((c) => !code || c.session_code === code).map((c, i) => ({ id: `r${i}`, userid: "u1", ...c })),
        records_remaining: 0,
      });
    }
    if (route === "GET /api/v1/devices") {
      if (!this.devicesAllowed) return this.json(res, 403, { error: "insufficient_rights" });
      return this.json(res, 200, { devices: this.devices });
    }
    return this.json(res, 404, { error: `Unbekannte Route ${route}` });
  }
}
