"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Bell } from "lucide-react";
import { useRouter } from "next/navigation";
import * as React from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/overlays";
import { apiFetch } from "@/lib/client/api";
import { qk, useNotifications } from "@/lib/client/queries";
import { formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Benachrichtigungen zu Zuweisungen, fälligen Wiedervorlagen und SLA-Risiken. */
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

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next && unread > 0) markRead.mutate();
      }}
    >
      <PopoverTrigger className="relative flex size-8 items-center justify-center rounded-md text-ink-3 hover:bg-surface-2 hover:text-ink" aria-label={unread ? `Benachrichtigungen, ${unread} ungelesen` : "Benachrichtigungen"}>
        <Bell className="size-4" />
        {unread > 0 ? <span className="absolute top-1 right-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-danger px-1 text-[9px] font-semibold text-white">{unread > 9 ? "9+" : unread}</span> : null}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80">
        <div className="border-b border-line px-3 py-2 font-medium">Benachrichtigungen</div>
        <div className="scroll-thin max-h-96 overflow-y-auto">
          {notifications.data?.items.length ? (
            notifications.data.items.map((n) => (
              <button
                key={n.id}
                type="button"
                disabled={!n.ticketNumber}
                onClick={() => {
                  setOpen(false);
                  if (unread > 0) markRead.mutate();
                  if (n.ticketNumber) router.push(`/tickets/${n.ticketNumber}`);
                }}
                className="flex w-full gap-2.5 border-b border-line px-3 py-2.5 text-left last:border-b-0 hover:bg-surface-2 disabled:hover:bg-transparent"
              >
                <span className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", n.readAt ? "bg-transparent" : "bg-accent")} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block">{n.title}</span>
                  {n.ticketNumber ? (
                    <span className="block truncate text-[12px] text-ink-2">
                      #{n.ticketNumber} {n.ticketSubject}
                    </span>
                  ) : null}
                  {n.body ? <span className="block text-[12px] text-ink-2">{n.body}</span> : null}
                  <span className="block text-[11px] text-ink-3">{formatRelative(n.createdAt)}</span>
                </span>
              </button>
            ))
          ) : (
            <p className="px-3 py-8 text-center text-ink-2">Keine Benachrichtigungen.</p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
