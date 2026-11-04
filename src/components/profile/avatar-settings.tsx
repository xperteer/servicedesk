"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ImageUp, Trash2 } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Avatar, Spinner } from "@/components/ui/misc";
import { apiFetch } from "@/lib/client/api";
import { showError, useMeta } from "@/lib/client/queries";
import type { SessionUser } from "@/lib/context";

const ACCEPT = "image/png,image/jpeg,image/gif,image/webp";
const MAX_BYTES = 256 * 1024;

/** Eigenes Profilbild: Vorschau, hochladen oder entfernen. Es erscheint bei den eigenen Antworten im Ticket und im Kundenportal. */
export function AvatarSettings({ user }: { user: SessionUser }) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const input = React.useRef<HTMLInputElement>(null);
  const me = useMeta().data?.users.find((u) => u.id === user.id);
  const avatarUrl = me?.avatarUrl ?? null;
  const refresh = () => void qc.invalidateQueries({ queryKey: ["meta"] });

  const upload = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.set("file", file);
      return apiFetch<{ ok: true }>("/api/v1/me/avatar", { method: "POST", body: form });
    },
    onSuccess: () => {
      refresh();
      toast.success("Profilbild gespeichert.");
    },
    onError: showError,
  });
  const remove = useMutation({
    mutationFn: () => apiFetch<{ ok: true }>("/api/v1/me/avatar", { method: "DELETE" }),
    onSuccess: () => {
      refresh();
      toast.success("Profilbild entfernt.");
    },
    onError: showError,
  });

  return (
    <section className="mb-4 rounded-lg border border-line bg-surface px-4 py-3.5" aria-labelledby="avatar-heading">
      <h2 id="avatar-heading" className="mb-1 text-[14px] font-semibold">
        Profilbild
      </h2>
      <p className="mb-3 text-[12px] text-ink-3">Erscheint bei Ihren Antworten im Ticket und im Kundenportal. PNG, JPEG, GIF oder WebP, höchstens 256 KB.</p>
      <div className="flex items-center gap-4">
        {avatarUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- Profilbild aus dem eigenen Endpunkt
          <img src={avatarUrl} alt="" width={64} height={64} className="size-16 rounded-full object-cover" />
        ) : (
          <Avatar name={user.name} size={64} />
        )}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" disabled={upload.isPending} onClick={() => input.current?.click()}>
            {upload.isPending ? <Spinner className="size-3.5" /> : <ImageUp className="size-3.5" />} Bild hochladen
          </Button>
          {avatarUrl ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={remove.isPending}
              onClick={async () => {
                if (await confirm({ title: "Profilbild entfernen?", confirmLabel: "Entfernen" })) remove.mutate();
              }}
            >
              <Trash2 className="size-3.5" /> Entfernen
            </Button>
          ) : null}
        </div>
        <input
          ref={input}
          type="file"
          accept={ACCEPT}
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            if (file.size > MAX_BYTES) {
              toast.error("Das Profilbild darf höchstens 256 KB groß sein.");
              return;
            }
            upload.mutate(file);
          }}
        />
      </div>
    </section>
  );
}
