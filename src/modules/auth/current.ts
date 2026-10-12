import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { Ctx } from "@/lib/context";
import { ctxFromSession, resolveSession, SESSION_COOKIE } from "./session";

/** Für Server Components: aktueller Kontext oder null. */
export async function getCurrentCtx(): Promise<Ctx | null> {
  const store = await cookies();
  const session = await resolveSession(store.get(SESSION_COOKIE)?.value);
  return session ? ctxFromSession(session) : null;
}

/** Für Server Components: leitet zur Anmeldung um, wenn keine Sitzung besteht. */
export async function requireCtx(returnTo?: string): Promise<Ctx> {
  const ctx = await getCurrentCtx();
  if (!ctx) redirect(returnTo ? `/login?returnTo=${encodeURIComponent(returnTo)}` : "/login");
  return ctx;
}
