import { NextRequest } from "next/server";
import { createSession, SESSION_COOKIE } from "@/modules/auth/session";

type Route<P extends Record<string, string>> = (req: NextRequest, ctx: { params: Promise<P> }) => Promise<Response>;

/** Ruft eine API-Route wie der Browser auf: mit Sitzungscookie des Benutzers und – bei schreibenden Aufrufen – eigenem Ursprung. */
export async function callRoute<P extends Record<string, string>>(
  route: Route<P>,
  user: { id: string },
  options: { method?: string; body?: unknown; params?: P; url?: string; headers?: Record<string, string> } = {},
) {
  const { token } = await createSession({ userId: user.id, authMethod: "DEV" });
  const req = new NextRequest(options.url ?? "http://localhost:3000/api/v1/test", {
    method: options.method ?? "GET",
    headers: { cookie: `${SESSION_COOKIE}=${token}`, ...(options.body !== undefined ? { "content-type": "application/json", origin: "http://localhost:3000" } : {}), ...options.headers },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const res = await route(req, { params: Promise.resolve(options.params ?? ({} as P)) });
  const text = await res.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.status, text, json: text ? (JSON.parse(text) as any) : null };
}
