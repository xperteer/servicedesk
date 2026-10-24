"use client";

import { Paperclip, X } from "lucide-react";
import * as React from "react";
import { usePortalText } from "./context";

export const MAX_FILES = 10;

/** Dateiauswahl für Ticket und Antwort: Liste der gewählten Dateien mit „Entfernen“. Geprüft wird auf dem Server. */
export function FilePicker({ files, onChange, id }: { files: File[]; onChange: (files: File[]) => void; id: string }) {
  const input = React.useRef<HTMLInputElement>(null);
  const { t, fmt } = usePortalText();
  return (
    <div>
      <input
        ref={input}
        id={id}
        type="file"
        multiple
        className="sr-only"
        aria-label={t.files.attach}
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          onChange([...files, ...picked].slice(0, MAX_FILES));
          e.target.value = "";
        }}
      />
      {files.length > 0 ? (
        <ul className="mb-2 flex flex-wrap gap-2" aria-label={t.files.chosen}>
          {files.map((file, i) => (
            <li key={`${file.name}-${i}`} className="inline-flex max-w-full items-center gap-2 rounded-full border border-line bg-surface-2 py-1 pr-1 pl-3 text-[13px]">
              <Paperclip className="size-3.5 shrink-0 text-ink-3" aria-hidden />
              <span className="truncate">{file.name}</span>
              <span className="shrink-0 text-ink-3">{fmt.bytes(file.size)}</span>
              <button type="button" onClick={() => onChange(files.filter((_, j) => j !== i))} className="inline-flex size-6 items-center justify-center rounded-full text-ink-3 hover:bg-surface hover:text-ink" aria-label={t.files.remove(file.name)}>
                <X className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {files.length < MAX_FILES ? (
        <button type="button" onClick={() => input.current?.click()} className="inline-flex items-center gap-2 rounded-full px-1 py-1 text-[14px] font-medium text-accent hover:underline">
          <Paperclip className="size-4" /> {t.files.add}
        </button>
      ) : null}
    </div>
  );
}
