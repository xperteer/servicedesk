"use client";

import { X } from "lucide-react";
import * as React from "react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/overlays";
import { parseRecipientInput, type MailAddressDto } from "@/lib/mail-ui";
import { cn } from "@/lib/utils";

export type RecipientFieldHandle = {
  /**
   * Übernimmt noch nicht bestätigten Text aus dem Eingabefeld. Liefert die danach gültige Liste – oder `null`,
   * wenn der Text keine gültige Adresse ist (die Meldung steht dann am Feld).
   */
  commitPending: () => string[] | null;
  focus: () => void;
};

type Props = {
  /** Zugänglicher Name des Eingabefelds: „An“ oder „CC“. */
  label: string;
  value: string[];
  onChange: (next: string[]) => void;
  /** Bekannte Adressen (Ansprechpartner, bisheriger E-Mail-Verlauf) – als Vorschläge und für die Anzeige der Namen. */
  suggestions: MailAddressDto[];
  /** Adressen, die hier nicht (noch einmal) angeboten oder angenommen werden, z. B. die des anderen Feldes. */
  exclude?: string[];
  /** Adresse des Support-Postfachs: nie Empfänger. */
  mailbox?: string | null;
  max: number;
  placeholder?: string;
  /** Strg/Cmd+Enter */
  onSubmit?: () => void;
  className?: string;
};

/**
 * Empfängerfeld einer E-Mail: Adressen als entfernbare Marken, Vorschläge aus den Daten des Tickets und freie
 * Eingabe gültiger Adressen (Enter, Komma, Semikolon oder Verlassen des Feldes übernimmt; eingefügte Listen werden zerlegt).
 */
export const RecipientField = React.forwardRef<RecipientFieldHandle, Props>(function RecipientField({ label, value, onChange, suggestions, exclude = [], mailbox, max, placeholder, onSubmit, className }, ref) {
  const [text, setText] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(-1);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const anchorRef = React.useRef<HTMLDivElement>(null);
  const listId = React.useId();
  const errorId = React.useId();

  const names = React.useMemo(() => new Map(suggestions.map((s) => [s.address, s.name])), [suggestions]);
  const full = value.length >= max;
  const query = text.trim().toLowerCase();
  const options = React.useMemo(
    () =>
      full
        ? []
        : suggestions
            .filter((s) => !value.includes(s.address) && !exclude.includes(s.address) && s.address !== mailbox)
            .filter((s) => !query || s.address.includes(query) || (s.name ?? "").toLowerCase().includes(query))
            .slice(0, 8),
    [suggestions, value, exclude, mailbox, query, full],
  );

  /** Nimmt Adressen auf; liefert die neue Liste oder `null` samt Meldung am Feld. */
  const add = (raw: string): string[] | null => {
    const { valid, invalid } = parseRecipientInput(raw);
    const next = [...value];
    let problem: string | null = null;
    for (const { address } of valid) {
      if (mailbox && address === mailbox) problem ??= "Das Support-Postfach selbst kann nicht Empfänger sein.";
      else if (next.includes(address)) continue;
      else if (exclude.includes(address)) problem ??= `${address} ist bereits als Empfänger eingetragen.`;
      else if (next.length >= max) problem ??= `Höchstens ${max} Empfänger im Feld „${label}“.`;
      else next.push(address);
    }
    if (invalid.length > 0) problem = `„${invalid[0]}“ ist keine gültige E-Mail-Adresse.`;
    if (next.length !== value.length) onChange(next);
    // Ungültiges bleibt zur Korrektur im Feld stehen.
    setText(invalid.join(" "));
    setError(problem);
    setActive(-1);
    return problem ? null : next;
  };

  const pick = (option: MailAddressDto) => {
    add(option.address);
    setText("");
    inputRef.current?.focus();
  };

  const remove = (address: string) => {
    onChange(value.filter((a) => a !== address));
    setError(null);
  };

  React.useImperativeHandle(ref, () => ({
    commitPending: () => (text.trim() ? add(text) : value),
    focus: () => inputRef.current?.focus(),
  }));

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      onSubmit?.();
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (options.length === 0) return;
      e.preventDefault();
      setOpen(true);
      setActive((i) => (e.key === "ArrowDown" ? (i + 1) % options.length : (i <= 0 ? options.length : i) - 1));
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (open && active >= 0 && options[active]) return pick(options[active]);
      if (!text.trim()) return;
      // Kein vollständige Adresse getippt, aber ein passender Vorschlag vorhanden: diesen übernehmen.
      if (parseRecipientInput(text).valid.length === 0 && options[0]) return pick(options[0]);
      add(text);
      return;
    }
    if ((e.key === "," || e.key === ";" || e.key === " ") && text.trim()) {
      // Leerzeichen trennt nur, wenn bis dahin eine vollständige Adresse steht („Vorname Nachname“ bleibt Suchtext).
      if (e.key === " " && parseRecipientInput(text).valid.length === 0) return;
      e.preventDefault();
      add(text);
      return;
    }
    if (e.key === "Backspace" && !text && value.length > 0) {
      remove(value.at(-1)!);
      return;
    }
    if (e.key === "Escape" && open) {
      e.stopPropagation();
      setOpen(false);
    }
  };

  const listOpen = open && options.length > 0;

  return (
    <Popover open={listOpen} onOpenChange={setOpen}>
      <div className={cn("min-w-0", className)}>
        <PopoverAnchor asChild>
          {/* Dünne Linie in der Akzentfarbe zeigt, welches Empfängerfeld gerade den Fokus hat. */}
          <div ref={anchorRef} className="flex min-h-7 cursor-text flex-wrap items-center gap-1 border-b border-transparent py-0.5 transition-colors focus-within:border-accent" onClick={() => inputRef.current?.focus()}>
            {value.map((address) => {
              const name = names.get(address);
              return (
                <span key={address} className="inline-flex h-6 max-w-full items-center gap-1 rounded border border-line bg-surface-2 pr-0.5 pl-1.5 text-[12px]" title={name ? `${name} <${address}>` : address}>
                  <span className="min-w-0 truncate">
                    {name ? <span className="font-medium">{name} </span> : null}
                    <span className={name ? "text-ink-2" : undefined}>{address}</span>
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      remove(address);
                    }}
                    aria-label={`${address} aus „${label}“ entfernen`}
                    className="flex size-4 shrink-0 items-center justify-center rounded-sm text-ink-3 hover:bg-line hover:text-ink"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              );
            })}
            <input
              ref={inputRef}
              role="combobox"
              aria-label={label}
              aria-expanded={listOpen}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={listOpen && active >= 0 ? `${listId}-${active}` : undefined}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              autoComplete="off"
              spellCheck={false}
              inputMode="email"
              value={text}
              disabled={full && !text}
              placeholder={full ? `Höchstens ${max}` : value.length === 0 ? (placeholder ?? "E-Mail-Adresse") : "Weitere Adresse"}
              onChange={(e) => {
                setText(e.target.value);
                setError(null);
                setOpen(true);
                setActive(-1);
              }}
              onFocus={() => setOpen(true)}
              onBlur={() => {
                // Beim Verlassen übernehmen, was eine gültige Adresse ist; Ungültiges bleibt mit Hinweis stehen.
                if (text.trim()) add(text);
                setOpen(false);
              }}
              onPaste={(e) => {
                const pasted = e.clipboardData.getData("text");
                if (!/[,;\n<]|\s/.test(pasted.trim())) return;
                e.preventDefault();
                add(`${text} ${pasted}`);
              }}
              onKeyDown={onKeyDown}
              className="h-6 min-w-32 flex-1 bg-transparent text-[13px] outline-none placeholder:text-ink-3 disabled:cursor-not-allowed"
            />
          </div>
        </PopoverAnchor>
        {error ? (
          <p id={errorId} role="alert" className="pb-0.5 text-[12px] text-danger">
            {error}
          </p>
        ) : null}
      </div>
      <PopoverContent
        id={listId}
        role="listbox"
        aria-label={`Vorschläge für „${label}“`}
        align="start"
        className="w-[min(22rem,calc(100vw-2rem))] p-1"
        // Der Fokus bleibt im Eingabefeld; die Liste wird mit den Pfeiltasten oder der Maus bedient.
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        onInteractOutside={(e) => {
          if (anchorRef.current?.contains(e.target as Node)) e.preventDefault();
        }}
      >
        {options.map((option, index) => (
          <div
            key={option.address}
            id={`${listId}-${index}`}
            role="option"
            aria-selected={index === active}
            // Kein Fokuswechsel beim Klicken – sonst griffe zuerst „Feld verlassen“.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => pick(option)}
            onMouseEnter={() => setActive(index)}
            className={cn("flex min-h-8 cursor-pointer flex-col justify-center rounded-md px-2 py-1", index === active && "bg-surface-2")}
          >
            <span className="truncate">{option.name ?? option.address}</span>
            {option.name ? <span className="truncate text-[11px] text-ink-3">{option.address}</span> : null}
          </div>
        ))}
      </PopoverContent>
    </Popover>
  );
});
