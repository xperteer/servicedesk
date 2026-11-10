"use client";

import * as React from "react";
import { ApiError, toError } from "@/lib/client/api";
import { portalText } from "@/lib/i18n/portal";
import type { Lang } from "@/lib/language";

const input = "h-12 w-full rounded-lg border border-line-strong bg-surface px-3.5 text-[15px] outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/25";
const primary = "flex h-12 w-full items-center justify-center rounded-full bg-accent font-semibold text-accent-ink transition-colors hover:bg-accent-hover disabled:opacity-60";
const secondary = "flex h-12 w-full items-center justify-center rounded-full border border-line-strong bg-surface font-semibold text-ink transition-colors hover:bg-surface-2 disabled:opacity-60";

async function post(path: string, body: unknown): Promise<{ redirect?: string }> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" });
  if (!res.ok) throw await toError(res);
  return (await res.json()) as { redirect?: string };
}

/**
 * Anmeldung ohne Microsoft-Konto: Adresse eingeben → E-Mail mit Link und Code → Code hier eingeben (oder Link öffnen).
 * `primary`: als einzige Anmeldung (ohne Microsoft-Knopf) hervorgehoben.
 */
export function PortalEmailLogin({ returnTo, lang, primary: isPrimary }: { returnTo: string; lang: Lang; primary: boolean }) {
  const t = portalText(lang).login;
  const [email, setEmail] = React.useState("");
  const [sentTo, setSentTo] = React.useState<string | null>(null);
  const [code, setCode] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const codeRef = React.useRef<HTMLInputElement>(null);

  const request = async (address: string) => {
    setBusy(true);
    setError(null);
    try {
      await post("/api/portal/auth/email/request", { email: address, returnTo, language: lang });
      setSentTo(address);
      setCode("");
      setTimeout(() => codeRef.current?.focus(), 0);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t.errors.provider_error!);
    } finally {
      setBusy(false);
    }
  };

  if (sentTo) {
    return (
      <div className="mt-6" data-portal-email-login="code">
        <div role="status" className="rounded-lg border border-accent/30 bg-accent-soft px-4 py-3">
          <p className="font-semibold text-ink">{t.emailSentTitle}</p>
          <p className="mt-1 text-[14px] text-ink-2">{t.emailSent(sentTo)}</p>
        </div>
        <form
          className="mt-4 space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError(null);
            try {
              const res = await post("/api/portal/auth/email/verify", { email: sentTo, code: code.replace(/\s+/g, ""), returnTo });
              window.location.assign(res.redirect ?? returnTo);
            } catch (err) {
              setError(err instanceof ApiError ? err.message : t.errors.provider_error!);
              setBusy(false);
            }
          }}
        >
          <label htmlFor="portal-login-code" className="block text-[14px] font-medium">
            {t.codeLabel}
          </label>
          <input
            ref={codeRef}
            id="portal-login-code"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/[^\d\s]/g, "").slice(0, 7))}
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{3}\s?\d{3}"
            required
            placeholder="123456"
            className={`${input} text-center font-mono text-[22px] tracking-[0.4em]`}
          />
          {error ? (
            <p role="alert" className="text-[14px] text-danger">
              {error}
            </p>
          ) : null}
          <button type="submit" disabled={busy || code.replace(/\s+/g, "").length !== 6} className={primary}>
            {busy ? t.codeChecking : t.codeSubmit}
          </button>
        </form>
        <div className="mt-3 flex flex-wrap justify-between gap-2 text-[14px]">
          <button type="button" className="text-accent hover:underline" onClick={() => setSentTo(null)}>
            {t.otherAddress}
          </button>
          <button type="button" className="text-accent hover:underline disabled:opacity-60" disabled={busy} onClick={() => void request(sentTo)}>
            {t.resend}
          </button>
        </div>
      </div>
    );
  }

  return (
    <form
      className="mt-6 space-y-3"
      data-portal-email-login="email"
      onSubmit={(e) => {
        e.preventDefault();
        void request(email.trim());
      }}
    >
      <label htmlFor="portal-login-email" className="block text-[14px] font-medium">
        {t.emailLabel}
      </label>
      <input id="portal-login-email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t.emailPlaceholder} className={input} />
      {error ? (
        <p role="alert" className="text-[14px] text-danger">
          {error}
        </p>
      ) : null}
      <button type="submit" disabled={busy} className={isPrimary ? primary : secondary}>
        {busy ? t.emailSending : t.emailSubmit}
      </button>
    </form>
  );
}

/** Seite hinter dem Link aus der E-Mail: erst der Klick meldet an (Sicherheitsfilter rufen Links vorab auf). */
export function PortalEmailLinkConfirm({ token, returnTo, lang }: { token: string; returnTo: string; lang: Lang }) {
  const t = portalText(lang).login;
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // Das Token nicht in Adresszeile und Verlauf des Browsers stehen lassen (gemeinsam genutzte Rechner, Bildschirmfreigabe).
  React.useEffect(() => {
    window.history.replaceState(null, "", window.location.pathname);
  }, []);
  return (
    <div className="mt-6 space-y-3">
      {error ? (
        <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-[14px] text-danger">
          {error}
        </p>
      ) : null}
      <button
        type="button"
        disabled={busy}
        className={primary}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            const res = await post("/api/portal/auth/email/verify", { token, returnTo });
            window.location.assign(res.redirect ?? returnTo);
          } catch (err) {
            setError(err instanceof ApiError ? err.message : t.errors.provider_error!);
            setBusy(false);
          }
        }}
      >
        {busy ? t.codeChecking : t.linkSubmit}
      </button>
    </div>
  );
}
