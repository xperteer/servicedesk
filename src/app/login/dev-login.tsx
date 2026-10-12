"use client";

import { useQuery } from "@tanstack/react-query";
import * as React from "react";
import { Avatar, ErrorNote, Spinner } from "@/components/ui/misc";
import { apiFetch } from "@/lib/client/api";
import { ROLE_LABEL } from "@/lib/labels";

type DevUser = { id: string; name: string; email: string; role: "ADMIN" | "AGENT" };

/** Entwicklungsadapter: Anmeldung als vorhandener Benutzer ohne Entra ID. In Produktion nicht verfügbar. */
export function DevLogin({ returnTo }: { returnTo: string }) {
  const users = useQuery({ queryKey: ["dev-users"], queryFn: () => apiFetch<{ users: DevUser[] }>("/api/auth/dev-login") });
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<unknown>(null);

  async function login(userId: string) {
    setBusy(userId);
    setError(null);
    try {
      await apiFetch("/api/auth/dev-login", { method: "POST", body: { userId } });
      window.location.assign(returnTo);
    } catch (err) {
      setError(err);
      setBusy(null);
    }
  }

  return (
    <section className="mt-8 rounded-lg border border-dashed border-warn/50 bg-warn-soft/50 p-3" aria-labelledby="dev-login-title">
      <h2 id="dev-login-title" className="font-medium text-warn">
        Entwicklungs-Anmeldung
      </h2>
      <p className="mt-0.5 text-[12px] text-ink-2">Nur für lokale Entwicklung und Tests (AUTH_DEV_LOGIN). In Produktion ist dieser Weg abgeschaltet.</p>
      <div className="mt-3 space-y-1.5">
        {users.isLoading ? <Spinner /> : null}
        <ErrorNote error={users.error ?? error} />
        {users.data?.users.length === 0 ? <p className="text-[12px] text-ink-2">Keine Benutzer vorhanden. Demo-Daten mit „npm run db:seed:demo“ anlegen.</p> : null}
        {users.data?.users.map((u) => (
          <button
            key={u.id}
            type="button"
            disabled={busy !== null}
            onClick={() => login(u.id)}
            className="flex w-full items-center gap-2.5 rounded-md border border-line bg-surface px-2.5 py-2 text-left transition-colors hover:border-line-strong hover:bg-surface-2 disabled:opacity-60"
          >
            <Avatar name={u.name} size={28} />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">Als {u.name} anmelden</span>
              <span className="block truncate text-[12px] text-ink-3">
                {u.email} – {ROLE_LABEL[u.role]}
              </span>
            </span>
            {busy === u.id ? <Spinner /> : null}
          </button>
        ))}
      </div>
    </section>
  );
}
