"use client";

import { useMutation } from "@tanstack/react-query";
import { Copy, FileText, Paperclip, ScanText, X } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ErrorNote, Spinner } from "@/components/ui/misc";
import { Dialog, DialogContent } from "@/components/ui/overlays";
import { apiFetch } from "@/lib/client/api";
import { useMeta } from "@/lib/client/queries";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";

const INLINE = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export type AttachmentInfo = { id: string; fileName: string; mimeType: string; sizeBytes: number };

/** Anhänge einer Nachricht: Bilder als Vorschau, alles andere als Download. */
export function AttachmentList({ attachments, className }: { attachments: AttachmentInfo[]; className?: string }) {
  if (attachments.length === 0) return null;
  return (
    <ul className={cn("flex flex-wrap gap-2", className)}>
      {attachments.map((a) => {
        const isImage = INLINE.has(a.mimeType);
        return (
          <li key={a.id} className="flex items-stretch gap-1">
            <a
              href={`/api/v1/attachments/${a.id}${isImage ? "?inline=1" : ""}`}
              target={isImage ? "_blank" : undefined}
              rel="noreferrer"
              download={isImage ? undefined : a.fileName}
              className="flex max-w-64 items-center gap-2 rounded-md border border-line bg-surface px-2 py-1.5 hover:border-line-strong"
              title={`${a.fileName} (${formatBytes(a.sizeBytes)})`}
            >
              {isImage ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={`/api/v1/attachments/${a.id}?inline=1`} alt="" className="size-8 shrink-0 rounded object-cover" loading="lazy" />
              ) : (
                <FileText className="size-4 shrink-0 text-ink-3" />
              )}
              <span className="min-w-0">
                <span className="block truncate text-[12px] font-medium">{a.fileName}</span>
                <span className="block text-[11px] text-ink-3">{formatBytes(a.sizeBytes)}</span>
              </span>
            </a>
            {isImage ? <OcrButton attachmentId={a.id} fileName={a.fileName} /> : null}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * „Text erkennen“ an einem Bild (Screenshot): Die KI liest den sichtbaren Text, etwa eine Fehlermeldung, zum Kopieren.
 * Nur sichtbar, wenn ein Sprachmodell eingerichtet ist; ob der Kunde KI erlaubt, prüft der Server.
 */
function OcrButton({ attachmentId, fileName }: { attachmentId: string; fileName: string }) {
  const llm = useMeta().data?.ai.llm ?? false;
  const [open, setOpen] = React.useState(false);
  const ocr = useMutation({ mutationFn: () => apiFetch<{ text: string; cached: boolean }>(`/api/v1/attachments/${attachmentId}/ocr`, { method: "POST" }) });
  if (!llm) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
          if (!ocr.data && !ocr.isPending) ocr.mutate();
        }}
        className="flex items-center gap-1 rounded-md border border-line bg-surface px-2 text-[11px] font-medium text-ink-2 hover:border-line-strong hover:text-ink"
        title="Text im Bild mit KI erkennen (z. B. eine Fehlermeldung)"
        aria-label={`Text in ${fileName} erkennen`}
      >
        <ScanText className="size-3.5" aria-hidden /> Text
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title="Text im Bild" description={fileName} wide>
          {ocr.isPending ? (
            <p className="flex items-center gap-2 py-4 text-ink-2">
              <Spinner className="size-4" /> Text wird erkannt …
            </p>
          ) : ocr.error ? (
            <ErrorNote error={ocr.error} />
          ) : ocr.data ? (
            ocr.data.text ? (
              <>
                <pre className="scroll-thin max-h-[50vh] overflow-auto rounded-md border border-line bg-canvas p-3 font-mono text-[12px] whitespace-pre-wrap" data-testid="ocr-text">
                  {ocr.data.text}
                </pre>
                <div className="mt-3 flex items-center justify-between gap-2">
                  <span className="text-[11px] text-ink-3">Von der KI erkannt – bitte vor dem Verwenden prüfen.</span>
                  <Button
                    size="sm"
                    onClick={() => {
                      void navigator.clipboard.writeText(ocr.data.text);
                      toast.success("Text kopiert");
                    }}
                  >
                    <Copy /> Kopieren
                  </Button>
                </div>
              </>
            ) : (
              <p className="py-4 text-ink-2">Im Bild ist kein lesbarer Text.</p>
            )
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

export type PendingFile = { key: string; name: string; size: number; status: "uploading" | "done" | "error"; id?: string; error?: string };

export function PendingFileChips({ files, onRemove }: { files: PendingFile[]; onRemove: (file: PendingFile) => void }) {
  if (files.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-1.5 px-3 pb-2">
      {files.map((f) => (
        <li key={f.key} className={cn("flex h-6 items-center gap-1.5 rounded border px-1.5 text-[12px]", f.status === "error" ? "border-danger/40 text-danger" : "border-line bg-surface")} title={f.error}>
          {f.status === "uploading" ? <Spinner className="size-3" /> : <Paperclip className="size-3 text-ink-3" />}
          <span className="max-w-40 truncate">{f.name}</span>
          <span className="text-ink-3">{f.status === "error" ? "fehlgeschlagen" : formatBytes(f.size)}</span>
          <button type="button" onClick={() => onRemove(f)} aria-label={`${f.name} entfernen`} className="text-ink-3 hover:text-ink">
            <X className="size-3" />
          </button>
        </li>
      ))}
    </ul>
  );
}

export function AttachButton({ onFiles, disabled }: { onFiles: (files: File[]) => void; disabled?: boolean }) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        multiple
        hidden
        tabIndex={-1}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length) onFiles(files);
          e.target.value = "";
        }}
      />
      <button
        type="button"
        disabled={disabled}
        onClick={() => inputRef.current?.click()}
        title="Dateien anhängen"
        aria-label="Dateien anhängen"
        className="flex size-7 items-center justify-center rounded text-ink-3 hover:bg-black/5 hover:text-ink disabled:opacity-50 dark:hover:bg-white/10"
      >
        <Paperclip className="size-3.5" />
      </button>
    </>
  );
}
