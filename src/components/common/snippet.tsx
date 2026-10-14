import * as React from "react";
import { cn } from "@/lib/utils";

/** Hebt die vom Server mit « » markierten Treffer hervor (ohne HTML zu interpretieren). */
export function Snippet({ text, className }: { text: string; className?: string }) {
  const parts = text.split(/[«»]/);
  return (
    <span className={cn("block truncate text-[12px] text-ink-3", className)}>
      {parts.map((part, i) => (i % 2 === 1 ? <mark key={i} className="rounded-sm bg-accent-soft px-0.5 text-ink">{part}</mark> : <React.Fragment key={i}>{part}</React.Fragment>))}
    </span>
  );
}
