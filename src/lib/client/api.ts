/** Schlanker Client für die REST-API. Wirft `ApiError` mit der vom Server gelieferten, benutzerlesbaren Meldung. */

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type Options = { method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE"; body?: unknown; query?: Record<string, string | number | boolean | undefined | null | object>; signal?: AbortSignal };

function buildUrl(path: string, query?: Options["query"]): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "") continue;
    params.set(key, typeof value === "object" ? JSON.stringify(value) : String(value));
  }
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

export async function toError(res: Response): Promise<ApiError> {
  let message = `Anfrage fehlgeschlagen (${res.status}).`;
  let code = "http_error";
  let details: unknown;
  try {
    const json = (await res.json()) as { error?: { message?: string; code?: string; details?: unknown } };
    if (json.error?.message) message = json.error.message;
    if (json.error?.code) code = json.error.code;
    details = json.error?.details;
    if (code === "validation" && Array.isArray(details) && details.length) {
      const first = details[0] as { path?: string; message?: string };
      if (first.message) message = first.path ? `${first.message} (${first.path})` : first.message;
    }
  } catch {
    // Antwort ohne JSON – Standardmeldung verwenden.
  }
  return new ApiError(message, res.status, code, details);
}

export async function apiFetch<T>(path: string, options: Options = {}): Promise<T> {
  const isForm = typeof FormData !== "undefined" && options.body instanceof FormData;
  const res = await fetch(buildUrl(path, options.query), {
    method: options.method ?? "GET",
    headers: options.body !== undefined && !isForm ? { "content-type": "application/json" } : undefined,
    body: options.body === undefined ? undefined : isForm ? (options.body as FormData) : JSON.stringify(options.body),
    credentials: "same-origin",
    signal: options.signal,
  });
  if (res.status === 401 && typeof window !== "undefined" && !window.location.pathname.startsWith("/login")) {
    // Sitzung abgelaufen: zur Anmeldung, danach zurück zur aktuellen Seite (bewusst vollständiger Seitenwechsel).
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign(`/login?returnTo=${encodeURIComponent(window.location.pathname + window.location.search)}`);
    throw new ApiError("Sitzung abgelaufen.", 401, "unauthorized");
  }
  if (!res.ok) throw await toError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}
