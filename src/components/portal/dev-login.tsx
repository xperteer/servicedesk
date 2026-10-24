"use client";

import * as React from "react";
import { ApiError, toError } from "@/lib/client/api";
import { portalText } from "@/lib/i18n/portal";
import type { Lang } from "@/lib/language";

/** ENTWICKLUNGSADAPTER – Anmeldung im Portal mit einer E-Mail-Adresse, ohne Microsoft. Nur sichtbar, wenn aktiv. */
export function PortalDevLogin({ returnTo, lang = "DE" }: { returnTo: string; home: string; lang?: Lang }) {
  const t = portalText(lang).login;
  const [email, setEmail] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  return (
    <form
      className="mt-8 rounded-lg border border-dashed border-warn/50 bg-warn-soft/40 p-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          const res = await fetch("/api/portal/auth/dev-login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }), credentials: "same-origin" });
          if (!res.ok) throw await toError(res);
          window.location.assign(returnTo);
        } catch (err) {
          setError(err instanceof ApiError ? err.message : t.devFailed);
          setBusy(false);
        }
      }}
    >
      <p className="mb-2 text-[13px] font-semibold text-warn">{t.devTitle}</p>
      <label htmlFor="portal-dev-email" className="sr-only">
        {t.devEmail}
      </label>
      <div className="flex gap-2">
        <input id="portal-dev-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t.devPlaceholder} className="h-10 min-w-0 flex-1 rounded-lg border border-line-strong bg-surface px-3 text-[14px]" />
        <button type="submit" disabled={busy} className="h-10 rounded-lg border border-line-strong bg-surface px-3 text-[14px] font-medium hover:bg-surface-2">
          {t.devSubmit}
        </button>
      </div>
      {error ? <p className="mt-2 text-[13px] text-danger">{error}</p> : null}
    </form>
  );
}
