"use client";

import { AlertDialog } from "radix-ui";
import * as React from "react";
import { Button } from "./button";

/** `cancelLabel`: Beschriftung von „Abbrechen“ (z. B. englisch im Kundenportal). */
type ConfirmOptions = { title: string; description?: string; confirmLabel: string; cancelLabel?: string; danger?: boolean };
type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = React.createContext<ConfirmFn | null>(null);

/**
 * Rückfrage vor Aktionen, die sich nicht rückgängig machen lassen (Ticket schließen, löschen, verwerfen).
 * Bewusst sparsam eingesetzt – alles Umkehrbare geschieht ohne Dialog.
 */
export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = React.useState<(ConfirmOptions & { resolve: (ok: boolean) => void }) | null>(null);
  const confirm = React.useCallback<ConfirmFn>((options) => new Promise<boolean>((resolve) => setState({ ...options, resolve })), []);
  const close = (ok: boolean) => {
    state?.resolve(ok);
    setState(null);
  };
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <AlertDialog.Root open={state !== null} onOpenChange={(open) => !open && close(false)}>
        <AlertDialog.Portal>
          <AlertDialog.Overlay className="fixed inset-0 z-[70] bg-black/35 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
          <AlertDialog.Content className="fixed top-[22vh] left-1/2 z-[70] w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 rounded-xl border border-line bg-surface p-5 shadow-pop data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95">
            <AlertDialog.Title className="text-[15px] font-semibold">{state?.title}</AlertDialog.Title>
            <AlertDialog.Description className="mt-1.5 text-ink-2">{state?.description ?? "Diese Aktion lässt sich nicht rückgängig machen."}</AlertDialog.Description>
            <div className="mt-5 flex justify-end gap-2">
              <AlertDialog.Cancel asChild>
                <Button variant="ghost">{state?.cancelLabel ?? "Abbrechen"}</Button>
              </AlertDialog.Cancel>
              <AlertDialog.Action asChild>
                <Button variant={state?.danger ? "danger" : "primary"} onClick={() => close(true)}>
                  {state?.confirmLabel}
                </Button>
              </AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): ConfirmFn {
  const confirm = React.useContext(ConfirmContext);
  if (!confirm) throw new Error("useConfirm muss innerhalb von <ConfirmProvider> verwendet werden.");
  return confirm;
}

/** Einheitliche Rückfrage vor dem endgültigen Schließen von Tickets. */
export const CLOSE_TICKET_CONFIRM = (count = 1): ConfirmOptions => ({
  title: count === 1 ? "Ticket endgültig schließen?" : `${count} Tickets endgültig schließen?`,
  description: "Geschlossene Tickets lassen sich nicht wieder öffnen oder ändern. Für spätere Anliegen legen Sie ein Folgeticket an. Zum Abschließen der Arbeit genügt in der Regel „Gelöst“.",
  confirmLabel: count === 1 ? "Ticket schließen" : "Tickets schließen",
  danger: true,
});
