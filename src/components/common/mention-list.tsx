"use client";

import type { SuggestionKeyDownProps, SuggestionProps } from "@tiptap/suggestion";
import * as React from "react";
import { Avatar } from "@/components/ui/misc";
import { cn } from "@/lib/utils";

export type MentionCandidate = { id: string; name: string; email: string; me?: boolean };

export type MentionListHandle = { onKeyDown: (props: SuggestionKeyDownProps) => boolean };

/**
 * Auswahlliste nach „@“ in einer internen Notiz: Mitarbeiter mit Zugriff auf den Kunden des Tickets. Pfeiltasten,
 * Enter bzw. Tab übernehmen, Escape schließt. Wird vom Editor über `ReactRenderer` an der Schreibmarke eingeblendet.
 */
export const MentionList = React.forwardRef<MentionListHandle, SuggestionProps<MentionCandidate, { id: string; label: string }>>(function MentionList(props, ref) {
  const [selectedIndex, setSelectedIndex] = React.useState(0);
  const items = props.items;
  const [lastItems, setLastItems] = React.useState(items);
  // Neue Trefferliste: Auswahl wieder oben beginnen (ohne Effekt, beim Rendern abgeglichen).
  if (lastItems !== items) {
    setLastItems(items);
    setSelectedIndex(0);
  }
  const select = (index: number) => {
    const item = items[index];
    if (item) props.command({ id: item.id, label: item.name });
  };

  React.useImperativeHandle(ref, () => ({
    onKeyDown: ({ event }) => {
      if (items.length === 0) return false;
      if (event.key === "ArrowDown") {
        setSelectedIndex((i) => (i + 1) % items.length);
        return true;
      }
      if (event.key === "ArrowUp") {
        setSelectedIndex((i) => (i + items.length - 1) % items.length);
        return true;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        select(selectedIndex);
        return true;
      }
      return false;
    },
  }));

  return (
    <div role="listbox" aria-label="Mitarbeiter erwähnen" className="z-50 max-h-64 w-72 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-lg" data-testid="mention-list">
      {items.length ? (
        items.map((item, index) => (
          <button
            key={item.id}
            type="button"
            role="option"
            aria-selected={index === selectedIndex}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => select(index)}
            className={cn("flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left pointer-coarse:py-2.5", index === selectedIndex ? "bg-accent-soft text-accent" : "hover:bg-surface-2")}
          >
            <Avatar name={item.name} size={22} />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">
                {item.name}
                {item.me ? <span className="ml-1 text-[11px] font-normal text-ink-3">(Sie)</span> : null}
              </span>
              <span className="block truncate text-[11px] text-ink-3">{item.email}</span>
            </span>
          </button>
        ))
      ) : (
        <p className="px-2 py-1.5 text-[12px] text-ink-3">Niemand gefunden – nur Mitarbeiter mit Zugriff auf diesen Kunden.</p>
      )}
    </div>
  );
});
