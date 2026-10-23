"use client";

import { Placeholder } from "@tiptap/extensions";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Bold, Code, Italic, List, ListOrdered, Quote, SquareCode } from "lucide-react";
import * as React from "react";
import { cn } from "@/lib/utils";

export type RichTextEditorHandle = {
  focus: () => void;
  clear: () => void;
  isEmpty: () => boolean;
  /** Fügt HTML an der Schreibmarke ein (z. B. eine Antwortvorlage). Der Editor übernimmt nur, was sein Schema kennt. */
  insertHtml: (html: string) => void;
};

type Props = {
  initialHtml?: string;
  onChange?: (html: string) => void;
  /** Strg/Cmd+Enter */
  onSubmit?: () => void;
  placeholder?: string;
  ariaLabel: string;
  minHeight?: number;
  className?: string;
  footer?: React.ReactNode;
  /** Weitere Bedienelemente der Werkzeugleiste, hinter den Formatierungen (z. B. das Menü „Vorlage“). */
  toolbarExtra?: React.ReactNode;
};

function ToolbarButton({ editor, name, label, run, children }: { editor: Editor; name: string; label: string; run: (e: Editor) => void; children: React.ReactNode }) {
  const active = editor.isActive(name);
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => run(editor)}
      className={cn("flex size-7 shrink-0 items-center justify-center rounded text-ink-3 hover:bg-black/5 hover:text-ink dark:hover:bg-white/10 [&_svg]:size-3.5 pointer-coarse:size-10 pointer-coarse:[&_svg]:size-4", active && "bg-black/8 text-ink dark:bg-white/15")}
    >
      {children}
    </button>
  );
}

/** Formatierungen, die Editor und Vorschau kennen – alles andere verwirft das Schema beim Einlesen von HTML. */
const baseExtensions = () => StarterKit.configure({ heading: false, horizontalRule: false, link: { openOnClick: false, autolink: true, defaultProtocol: "https" } });

/**
 * Nur lesbare Darstellung von Editor-HTML (z. B. die Vorschau der Signatur während der Eingabe).
 * Das HTML wird nicht in die Seite geschrieben, sondern wie im Editor über dessen Schema eingelesen:
 * Unbekannte Elemente, Skripte und Attribute entfallen dabei.
 */
export function RichTextPreview({ html, ariaLabel, className }: { html: string; ariaLabel: string; className?: string }) {
  const editor = useEditor({
    immediatelyRender: false,
    editable: false,
    extensions: [baseExtensions()],
    content: html,
    editorProps: { attributes: { class: "rich-text", "aria-label": ariaLabel, role: "document" } },
  });
  React.useEffect(() => {
    if (editor && editor.getHTML() !== html) editor.commands.setContent(html, { emitUpdate: false });
  }, [editor, html]);
  return <EditorContent editor={editor} className={className} />;
}

/** Editor für Antworten, Notizen und Ticketbeschreibungen (Tiptap). Liefert bereinigbares HTML. */
export const RichTextEditor = React.forwardRef<RichTextEditorHandle, Props>(function RichTextEditor(
  { initialHtml = "", onChange, onSubmit, placeholder, ariaLabel, minHeight = 96, className, footer, toolbarExtra },
  ref,
) {
  const submitRef = React.useRef(onSubmit);
  const changeRef = React.useRef(onChange);
  React.useEffect(() => {
    submitRef.current = onSubmit;
    changeRef.current = onChange;
  });

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [baseExtensions(), Placeholder.configure({ placeholder: placeholder ?? "" })],
    content: initialHtml,
    editorProps: {
      attributes: { class: "rich-text px-3 py-2.5", role: "textbox", "aria-multiline": "true", "aria-label": ariaLabel },
      handleKeyDown: (_view, event) => {
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
          submitRef.current?.();
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: e }) => changeRef.current?.(e.isEmpty ? "" : e.getHTML()),
  });

  // Platzhalter folgt dem Modus (Antwort/Notiz), ohne den Editor neu aufzubauen.
  React.useEffect(() => {
    if (!editor) return;
    const ext = editor.extensionManager.extensions.find((e) => e.name === "placeholder");
    if (ext) {
      ext.options.placeholder = placeholder ?? "";
      editor.view.dispatch(editor.state.tr);
    }
  }, [editor, placeholder]);

  React.useImperativeHandle(
    ref,
    () => ({
      focus: () => editor?.commands.focus("end"),
      clear: () => editor?.commands.clearContent(true),
      isEmpty: () => editor?.isEmpty ?? true,
      insertHtml: (html) => editor?.chain().focus().insertContent(html).run(),
    }),
    [editor],
  );

  return (
    <div className={cn("flex flex-col", className)}>
      {/* Höchstens 40 % der sichtbaren Höhe – auf Touch-Geräten der Bereich über der Bildschirmtastatur. */}
      <div className="scroll-thin cursor-text overflow-y-auto" style={{ minHeight, maxHeight: "min(40vh, calc(var(--app-height, 100dvh) * 0.4))" }} onClick={() => editor?.commands.focus()}>
        <EditorContent editor={editor} style={{ minHeight }} />
      </div>
      {/* Auf schmalen Bildschirmen umbrechen: erst die Formatierungen, darunter Anhängen und Senden.
          Mit Touch stehen die (größeren) Formatierungen in einer eigenen, waagerecht scrollenden Zeile. */}
      <div className="flex flex-wrap items-center gap-x-0.5 gap-y-1 px-1.5 pb-1.5">
        {editor ? (
          <div className="contents pointer-coarse:flex pointer-coarse:min-w-0 pointer-coarse:basis-full pointer-coarse:scroll-x-touch pointer-coarse:items-center pointer-coarse:gap-x-0.5">
            <ToolbarButton editor={editor} name="bold" label="Fett (Strg+B)" run={(e) => e.chain().focus().toggleBold().run()}><Bold /></ToolbarButton>
            <ToolbarButton editor={editor} name="italic" label="Kursiv (Strg+I)" run={(e) => e.chain().focus().toggleItalic().run()}><Italic /></ToolbarButton>
            <ToolbarButton editor={editor} name="bulletList" label="Aufzählung" run={(e) => e.chain().focus().toggleBulletList().run()}><List /></ToolbarButton>
            <ToolbarButton editor={editor} name="orderedList" label="Nummerierte Liste" run={(e) => e.chain().focus().toggleOrderedList().run()}><ListOrdered /></ToolbarButton>
            <ToolbarButton editor={editor} name="blockquote" label="Zitat" run={(e) => e.chain().focus().toggleBlockquote().run()}><Quote /></ToolbarButton>
            <ToolbarButton editor={editor} name="code" label="Code im Text" run={(e) => e.chain().focus().toggleCode().run()}><Code /></ToolbarButton>
            <ToolbarButton editor={editor} name="codeBlock" label="Codeblock (SQL, Logs)" run={(e) => e.chain().focus().toggleCodeBlock().run()}><SquareCode /></ToolbarButton>
            {toolbarExtra}
          </div>
        ) : null}
        <div className="ml-auto flex items-center gap-2">{footer}</div>
      </div>
    </div>
  );
});
