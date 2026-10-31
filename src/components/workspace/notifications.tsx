"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Bell } from "lucide-react";
import { useRouter } from "next/navigation";
import * as React from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/overlays";
import { apiFetch } from "@/lib/client/api";
import { qk, useNotifications } from "@/lib/client/queries";
import { formatRelative } from "@/lib/format";
import { notificationTarget } from "@/lib/labels";
import { cn } from "@/lib/utils";

/** Benachrichtigungen zu Zuweisungen, fälligen Wiedervorlagen, SLA-Risiken, E-Mails (neue Tickets, Kundenantworten, Zuordnung, Zustellung) und Monitoring. */
export function NotificationsBell() {
  const router = useRouter();
  const qc = useQueryClient();
  const notifications = useNotifications();
  const [open, setOpen] = React.useState(false);
  const markRead = useMutation({
    mutationFn: () => apiFetch("/api/v1/notifications", { method: "POST", body: {} }),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.notifications }),
  });
  const unread = notifications.data?.unread ?? 0;
  // Zähler im Tab und in der Fensterleiste: „(3) xperteer ServiceDesk“, solange etwas ungelesen ist. Die Glocke wird alle
  // 30 s aktualisiert – damit erscheinen auch neue Tickets im Tab, ohne dass die Anwendung im Vordergrund sein muss.
  const baseTitle = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (baseTitle.current === null) baseTitle.current = document.title.replace(/^\(\d+(\+)?\)\s*/, "");
    const base = baseTitle.current;
    document.title = unread > 0 ? `(${unread > 99 ? "99+" : unread}) ${base}` : base;
  }, [unread]);
  React.useEffect(() => () => {
    if (baseTitle.current !== null) document.title = baseTitle.current;
  }, []);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        // Beim Öffnen den aktuellen Stand holen (sonst erst mit der nächsten regelmäßigen Aktualisierung).
        if (next) void notifications.refetch();
        if (!next && unread > 0) markRead.mutate();
      }}
    >
      <PopoverTrigger className="relative flex size-8 items-center justify-center rounded-md text-ink-3 hover:bg-surface-2 hover:text-ink pointer-coarse:size-10 [&_svg]:pointer-coarse:size-[18px]" aria-label={unread ? `Benachrichtigungen, ${unread} ungelesen` : "Benachrichtigungen"}>
        <Bell className="size-4" />
        {unread > 0 ? <span className="absolute top-1 right-1 pointer-coarse:top-1.5 pointer-coarse:right-1.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-danger px-1 text-[9px] font-semibold text-white">{unread > 9 ? "9+" : unread}</span> : null}
      </PopoverTrigger>
      {/* Smartphone: fast volle Breite und Höhe bis knapp über die Navigation. */}
      <PopoverContent align="end" collisionPadding={8} className="w-80 max-w-[calc(100vw-1rem)]">
        <div className="border-b border-line px-3 py-2 font-medium">Benachrichtigungen</div>
        <div className="scroll-thin max-h-96 overflow-y-auto max-md:max-h-[calc(var(--app-height,100dvh)-9rem)]">
          {notifications.data?.items.length ? (
            notifications.data.items.map((n) => {
              // Ziel: das Ticket – oder, bei E-Mails ohne Kundenzuordnung, die E-Mail im E-Mail-Eingang.
              const target = notificationTarget(n);
              return (
                <button
                  key={n.id}
                  type="button"
                  disabled={!target}
                  data-type={n.type}
                  onClick={() => {
                    setOpen(false);
                    if (unread > 0) markRead.mutate();
                    if (target?.kind === "ticket") router.push(`/tickets/${target.ticketNumber}`);
                    else if (target?.kind === "mail") router.push(`/mail?message=${encodeURIComponent(target.mailMessageId)}`);
                    else if (target?.kind === "customer") router.push(`/customers/${encodeURIComponent(target.organizationId)}`);
                    else if (target?.kind === "monitoring") router.push("/monitoring");
                  }}
                  className="flex w-full gap-2.5 border-b border-line px-3 py-2.5 text-left last:border-b-0 hover:bg-surface-2 disabled:hover:bg-transparent pointer-coarse:py-3"
                >
                  <span className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", n.readAt ? "bg-transparent" : "bg-accent")} aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block">{n.title}</span>
                    {n.ticketNumber ? (
                      <span className="block truncate text-[12px] text-ink-2">
                        #{n.ticketNumber} {n.ticketSubject}
                      </span>
                    ) : null}
                    {n.body ? <span className="line-clamp-3 text-[12px] text-ink-2 wrap-anywhere">{n.body}</span> : null}
                    <span className="block text-[11px] text-ink-3">
                      {formatRelative(n.createdAt)}
                      {target?.kind === "mail" ? " · im E-Mail-Eingang öffnen" : ""}
                    </span>
                  </span>
                </button>
              );
            })
          ) : (
            <p className="px-3 py-8 text-center text-ink-2">Keine Benachrichtigungen.</p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
