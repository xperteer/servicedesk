"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { toast } from "sonner";
import { ErrorNote } from "@/components/ui/misc";
import type { TicketPriority } from "@/generated/prisma/enums";
import { portalFetch } from "@/lib/client/portal";
import { PORTAL_PRIORITY_LABEL } from "@/lib/labels";
import { cn } from "@/lib/utils";
import { usePortal } from "./context";
import { FilePicker } from "./files";
import { PortalBand, PortalFooter, PortalMain } from "./shell";

const PRIORITIES: TicketPriority[] = ["LOW", "NORMAL", "HIGH", "URGENT"];
const field = "w-full rounded-lg border border-line-strong bg-surface px-3 placeholder:text-ink-3 focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/25 focus-visible:outline-none";

/** Neues Ticket: Betreff, Beschreibung, Dringlichkeit aus Kundensicht, Anhänge. */
export function PortalNewTicket() {
  const { href, loginPath } = usePortal();
  const router = useRouter();
  const qc = useQueryClient();
  const [subject, setSubject] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [priority, setPriority] = React.useState<TicketPriority>("NORMAL");
  const [files, setFiles] = React.useState<File[]>([]);
  const create = useMutation({
    mutationFn: () => {
      const body = new FormData();
      body.set("subject", subject);
      body.set("description", description);
      body.set("priority", priority);
      for (const f of files) body.append("files", f);
      return portalFetch<{ number: number }>("/api/portal/tickets", { method: "POST", body, loginPath });
    },
    onSuccess: async ({ number }) => {
      await qc.invalidateQueries({ queryKey: ["portal"] });
      toast.success(`Ticket #${number} eröffnet – wir melden uns.`);
      router.push(href(`/tickets/${number}`));
    },
  });

  return (
    <>
      <PortalBand
        eyebrow={
          <Link href={href("/")} className="inline-flex items-center gap-1.5 hover:text-band-ink">
            <ArrowLeft className="size-4" /> Meine Tickets
          </Link>
        }
        title="Neues Ticket"
        subtitle="Beschreiben Sie Ihr Anliegen möglichst genau – Fehlermeldungen, betroffene Systeme, seit wann es auftritt. Screenshots helfen."
      />
      <PortalMain>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
          className="max-w-3xl space-y-6 rounded-xl border border-line bg-surface p-5 sm:p-7"
        >
          <div>
            <label htmlFor="portal-subject" className="mb-1.5 block font-semibold">
              Betreff
            </label>
            <input id="portal-subject" value={subject} onChange={(e) => setSubject(e.target.value)} required minLength={3} maxLength={200} placeholder="z. B. Druck von Lieferscheinen bricht ab" className={cn(field, "h-11")} />
          </div>
          <div>
            <label htmlFor="portal-description" className="mb-1.5 block font-semibold">
              Beschreibung
            </label>
            <textarea id="portal-description" value={description} onChange={(e) => setDescription(e.target.value)} required rows={9} maxLength={20000} className={cn(field, "py-2.5 leading-relaxed")} />
          </div>
          <fieldset>
            <legend className="mb-1 font-semibold">Wie dringend ist es?</legend>
            <p className="mb-3 text-[14px] text-ink-3">Ihre Einschätzung hilft uns bei der Einordnung.</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {PRIORITIES.map((p) => (
                <label key={p} className={cn("flex cursor-pointer items-center gap-3 rounded-lg border px-3.5 py-2.5 transition-colors", priority === p ? "border-accent bg-accent-soft/60" : "border-line hover:border-line-strong")}>
                  <input type="radio" name="priority" value={p} checked={priority === p} onChange={() => setPriority(p)} className="size-4 accent-(--accent)" />
                  <span>{PORTAL_PRIORITY_LABEL[p]}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div>
            <span className="mb-1.5 block font-semibold">Anhänge</span>
            <FilePicker id="portal-new-files" files={files} onChange={setFiles} />
          </div>
          <ErrorNote error={create.error} />
          <div className="flex flex-wrap items-center gap-3 border-t border-line pt-5">
            <button type="submit" disabled={create.isPending} className="inline-flex h-11 items-center rounded-full bg-accent px-6 font-semibold text-accent-ink transition-colors hover:bg-accent-hover disabled:opacity-50">
              {create.isPending ? "Wird eröffnet …" : "Ticket eröffnen"}
            </button>
            <Link href={href("/")} className="rounded-full px-4 py-2 text-ink-2 hover:text-ink">
              Abbrechen
            </Link>
          </div>
        </form>
      </PortalMain>
      <PortalFooter />
    </>
  );
}
