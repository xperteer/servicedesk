"use client";

import { Command } from "cmdk";
import { Check, ChevronsUpDown, Plus } from "lucide-react";
import * as React from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/overlays";
import { cn } from "@/lib/utils";

export type PickerOption = { value: string; label: string; hint?: string; icon?: React.ReactNode; keywords?: string[] };

type Base = {
  options: PickerOption[];
  /** Zugänglicher Name des Auslösers, z. B. „Bearbeiter“. */
  label: string;
  placeholder?: string;
  searchPlaceholder?: string;
  disabled?: boolean;
  className?: string;
  /** Eigene Darstellung des Auslösers (Standard: gewählter Eintrag). */
  renderValue?: (selected: PickerOption[]) => React.ReactNode;
  /** Erlaubt das Anlegen neuer Werte aus dem Suchtext (z. B. Tags). */
  onCreate?: (text: string) => void;
  /** Beschriftung des Eintrags zum Anlegen (Standard: „… anlegen“). */
  createLabel?: (text: string) => string;
  variant?: "field" | "inline";
  align?: "start" | "end";
};

type Single = Base & { multiple?: false; value: string | null; onChange: (value: string | null) => void; clearable?: boolean };
type Multi = Base & { multiple: true; value: string[]; onChange: (value: string[]) => void };

/**
 * Durchsuchbares Auswahlfeld (einfach oder mehrfach) – das einheitliche Bedienelement
 * für Status, Priorität, Bearbeiter, Kunden, Kategorien und Tags.
 */
export function Picker(props: Single | Multi) {
  const [open, setOpen] = React.useState(false);
  const [search, setSearch] = React.useState("");
  const listId = React.useId();
  const selectedValues = props.multiple ? props.value : props.value ? [props.value] : [];
  const selected = props.options.filter((o) => selectedValues.includes(o.value));
  const variant = props.variant ?? "field";

  const toggle = (value: string) => {
    if (props.multiple) {
      props.onChange(props.value.includes(value) ? props.value.filter((v) => v !== value) : [...props.value, value]);
    } else {
      props.onChange(value === props.value && props.clearable ? null : value);
      setOpen(false);
    }
    setSearch("");
  };

  const createText = search.trim();
  const canCreate = Boolean(props.onCreate && createText && !props.options.some((o) => o.label.toLowerCase() === createText.toLowerCase()));

  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setSearch(""); }}>
      <PopoverTrigger asChild disabled={props.disabled}>
        <button
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-controls={listId}
          aria-label={props.label}
          className={cn(
            "flex min-w-0 items-center justify-between gap-2 text-left text-[13px] transition-colors disabled:opacity-60",
            variant === "field"
              ? "h-8 w-full rounded-md border border-line-strong bg-surface px-2.5 hover:border-ink-3 data-[state=open]:border-accent pointer-coarse:h-10"
              : "h-7 rounded-md px-1.5 hover:bg-surface-2 data-[state=open]:bg-surface-2 pointer-coarse:h-10",
            props.className,
          )}
        >
          <span className={cn("min-w-0 flex-1 truncate", selected.length === 0 && "text-ink-3")}>
            {props.renderValue
              ? props.renderValue(selected)
              : selected.length === 0
                ? (props.placeholder ?? "Auswählen")
                : props.multiple
                  ? selected.map((s) => s.label).join(", ")
                  : (
                      <span className="flex items-center gap-1.5">
                        {selected[0]!.icon}
                        <span className="truncate">{selected[0]!.label}</span>
                      </span>
                    )}
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-ink-3" />
        </button>
      </PopoverTrigger>
      <PopoverContent align={props.align ?? "start"} className="w-[min(20rem,calc(100vw-2rem))] min-w-[var(--radix-popover-trigger-width)]">
        <Command shouldFilter loop>
          {(props.options.length > 7 || props.onCreate) && (
            <div className="border-b border-line px-2.5">
              <Command.Input value={search} onValueChange={setSearch} placeholder={props.searchPlaceholder ?? "Suchen …"} className="h-9 w-full bg-transparent text-[13px] outline-none placeholder:text-ink-3 pointer-coarse:h-11" />
            </div>
          )}
          <Command.List id={listId} className="scroll-thin max-h-64 overflow-y-auto p-1 pointer-coarse:max-h-[min(22rem,50dvh)]">
            <Command.Empty className="px-2 py-3 text-center text-ink-3">{canCreate ? "Eingabe mit Enter übernehmen" : "Keine Treffer"}</Command.Empty>
            {!props.multiple && props.clearable && props.value ? (
              <Command.Item value="__clear__" onSelect={() => { props.onChange(null); setOpen(false); }} className="flex h-8 items-center rounded-md px-2 text-ink-2 data-[selected=true]:bg-surface-2 pointer-coarse:h-11">
                Auswahl entfernen
              </Command.Item>
            ) : null}
            {props.options.map((option) => {
              const isSelected = selectedValues.includes(option.value);
              return (
                <Command.Item
                  key={option.value}
                  value={`${option.label} ${option.hint ?? ""} ${option.keywords?.join(" ") ?? ""} ${option.value}`}
                  onSelect={() => toggle(option.value)}
                  className="flex min-h-8 items-center gap-2 rounded-md px-2 py-1 data-[selected=true]:bg-surface-2 pointer-coarse:min-h-11"
                >
                  {option.icon}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{option.label}</span>
                    {option.hint ? <span className="block truncate text-[11px] text-ink-3">{option.hint}</span> : null}
                  </span>
                  {isSelected ? <Check className="size-3.5 shrink-0 text-accent" /> : null}
                </Command.Item>
              );
            })}
            {canCreate ? (
              <Command.Item value={`__create__ ${createText}`} forceMount onSelect={() => { props.onCreate?.(createText); setSearch(""); }} className="flex h-8 items-center gap-2 rounded-md px-2 data-[selected=true]:bg-surface-2 pointer-coarse:h-11">
                <Plus className="size-3.5 shrink-0 text-ink-3" /> <span className="truncate">{props.createLabel ? props.createLabel(createText) : `„${createText}“ anlegen`}</span>
              </Command.Item>
            ) : null}
          </Command.List>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
