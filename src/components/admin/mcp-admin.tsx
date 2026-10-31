"use client";

import { Copy, KeyRound, Plus } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Field, Input, NativeSelect } from "@/components/ui/input";
import { ErrorNote, Skeleton } from "@/components/ui/misc";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/overlays";
import type { ApiTokenScope } from "@/generated/prisma/enums";
import { useApiTokens, useCreateApiToken, useRevokeApiToken, type ApiTokenDto, type CreatedApiTokenDto } from "@/lib/client/mcp";
import { showError } from "@/lib/client/queries";
import { formatDate, formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import { bodyRow, headRow, Panel, th } from "./shared";

const SCOPE_LABEL: Record<ApiTokenScope, string> = {
  READ: "Nur lesen",
  READ_NOTES: "Lesen, interne Notizen und Tickets anlegen",
};

const VALIDITY = [
  { value: "30", label: "30 Tage" },
  { value: "90", label: "90 Tage" },
  { value: "365", label: "1 Jahr" },
  { value: "none", label: "Unbegrenzt (bis zum Widerruf)" },
] as const;

const STATE_LABEL: Record<ApiTokenDto["state"], string> = { active: "aktiv", expired: "abgelaufen", revoked: "widerrufen" };

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${what} kopiert`);
  } catch {
    toast.error("Kopieren nicht möglich – bitte von Hand markieren.");
  }
}

function CopyLine({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div>
      <p className="text-[12px] text-ink-3">{label}</p>
      <div className="flex items-start gap-2">
        <code className="block min-w-0 flex-1 rounded-md bg-surface-2 px-2.5 py-1.5 font-mono text-[12px] break-all" data-testid={testId}>
          {value}
        </code>
        <Button size="icon-sm" variant="ghost" aria-label={`${label} kopieren`} onClick={() => void copy(value, label)}>
          <Copy />
        </Button>
      </div>
    </div>
  );
}

function CreatedDialog({ created, onClose }: { created: CreatedApiTokenDto | null; onClose: () => void }) {
  return (
    <Dialog open={Boolean(created)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent title="Token angelegt" description={created ? `${created.apiToken.name} – ${SCOPE_LABEL[created.apiToken.scope]}` : undefined} wide>
        {created ? (
          <div className="space-y-4">
            <div role="status" className="rounded-md border border-warn/40 bg-warn-soft px-3 py-2 text-[12px] text-warn">
              Das Token wird nur jetzt angezeigt. Tragen Sie es direkt beim Assistenten ein und geben Sie es nicht in Chats oder Tickets weiter. Verloren? Einfach widerrufen und ein neues anlegen.
            </div>
            <CopyLine label="Token" value={created.token} testId="mcp-token" />
            <CopyLine label="Adresse des MCP-Servers" value={created.endpoint} />
            <CopyLine label="Kopfzeile (Header)" value={`Authorization: Bearer ${created.token}`} />
            <p className="text-[12px] text-ink-2">
              Im Assistenten einen MCP-Server vom Typ „Streamable HTTP“ (Remote-MCP) mit dieser Adresse anlegen und das Token als Bearer-Token bzw. in der Kopfzeile „Authorization“ angeben.
            </p>
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="primary" onClick={onClose}>
            Fertig
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CreateForm({ onCreated }: { onCreated: (c: CreatedApiTokenDto) => void }) {
  const [name, setName] = React.useState("");
  const [scope, setScope] = React.useState<ApiTokenScope>("READ");
  const [validity, setValidity] = React.useState<(typeof VALIDITY)[number]["value"]>("90");
  const create = useCreateApiToken();
  return (
    <form
      className="flex flex-wrap items-end gap-3 border-t border-line px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        create.mutate(
          { name: name.trim(), scope, validDays: validity === "none" ? null : Number(validity) },
          {
            onSuccess: (c) => {
              setName("");
              onCreated(c);
            },
            onError: showError,
          },
        );
      }}
    >
      <Field label="Name" className="w-48">
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="z. B. Grok" maxLength={80} required />
      </Field>
      <Field label="Rechte" className="w-80 max-w-full">
        <NativeSelect value={scope} onChange={(e) => setScope(e.target.value as ApiTokenScope)}>
          {(Object.keys(SCOPE_LABEL) as ApiTokenScope[]).map((s) => (
            <option key={s} value={s}>
              {SCOPE_LABEL[s]}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Field label="Gültig" className="w-56">
        <NativeSelect value={validity} onChange={(e) => setValidity(e.target.value as typeof validity)}>
          {VALIDITY.map((v) => (
            <option key={v.value} value={v.value}>
              {v.label}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Button type="submit" variant="primary" disabled={create.isPending || !name.trim()}>
        <Plus /> Token anlegen
      </Button>
    </form>
  );
}

export function McpTab() {
  const tokens = useApiTokens();
  const revoke = useRevokeApiToken();
  const confirm = useConfirm();
  const [created, setCreated] = React.useState<CreatedApiTokenDto | null>(null);

  const onRevoke = async (t: ApiTokenDto) => {
    const ok = await confirm({ title: `Token „${t.name}“ widerrufen?`, description: "Der Assistent verliert sofort den Zugriff. Das lässt sich nicht rückgängig machen.", confirmLabel: "Widerrufen", danger: true });
    if (ok) revoke.mutate(t.id, { onSuccess: () => toast.success("Token widerrufen"), onError: showError });
  };

  return (
    <Panel
      title="MCP-Zugang"
      description="Externe KI-Assistenten (z. B. Grok, Claude, ChatGPT) greifen über das Model Context Protocol auf Tickets, Kunden und Wissen zu – mit Ihren Rechten, ohne Kunden mit „KI-Verarbeitung ausgeschaltet“. E-Mails senden, Status ändern, Zeit buchen oder Tickets schließen kann ein Assistent nie."
    >
      {tokens.isLoading ? (
        <div className="p-4">
          <Skeleton className="h-16" />
        </div>
      ) : tokens.error ? (
        <div className="p-4">
          <ErrorNote error={tokens.error} />
        </div>
      ) : tokens.data ? (
        <>
          <div className="px-4 py-3">
            <CopyLine label="Adresse des MCP-Servers" value={tokens.data.endpoint} />
          </div>
          <div className="border-t border-line px-4 py-2 text-[12px] text-ink-2">
            Was ein Assistent liest, geht an dessen Anbieter – bei Grok an xAI in den USA. Dafür ist ein Auftragsverarbeitungsvertrag nötig. Jede Abfrage steht im Audit-Log.
          </div>
          {tokens.data.tokens.length ? (
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr className={headRow}>
                  <th className={cn(th, "px-3")}>Name</th>
                  <th className={cn(th, "px-3")}>Rechte</th>
                  <th className={cn(th, "px-3")}>Im Namen von</th>
                  <th className={cn(th, "px-3")}>Gültig bis</th>
                  <th className={cn(th, "px-3")}>Zuletzt genutzt</th>
                  <th className={cn(th, "px-3")}>Zustand</th>
                  <th className={cn(th, "px-3")} />
                </tr>
              </thead>
              <tbody>
                {tokens.data.tokens.map((t) => (
                  <tr key={t.id} className={cn(bodyRow, t.state !== "active" && "text-ink-3")} data-testid="api-token-row">
                    <td className="px-3 py-2">
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <KeyRound className="size-3.5 text-ink-3" aria-hidden />
                        {t.name}
                      </span>
                      <span className="block font-mono text-[11px] text-ink-3">…{t.last4}</span>
                    </td>
                    <td className="px-3 py-2">{SCOPE_LABEL[t.scope]}</td>
                    <td className="px-3 py-2">{t.user.name}</td>
                    <td className="px-3 py-2">{t.expiresAt ? formatDate(t.expiresAt) : "unbegrenzt"}</td>
                    <td className="px-3 py-2">{t.lastUsedAt ? formatRelative(t.lastUsedAt) : "nie"}</td>
                    <td className="px-3 py-2">{STATE_LABEL[t.state]}</td>
                    <td className="px-3 py-2 text-right">
                      {t.state === "active" ? (
                        <Button size="sm" variant="ghost" onClick={() => void onRevoke(t)} disabled={revoke.isPending}>
                          Widerrufen
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="border-t border-line px-4 py-3 text-ink-2">Noch kein Token. Legen Sie unten eines für Ihren Assistenten an.</p>
          )}
          <CreateForm onCreated={setCreated} />
        </>
      ) : null}
      <CreatedDialog created={created} onClose={() => setCreated(null)} />
    </Panel>
  );
}
