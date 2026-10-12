"use client";

import { Placeholder } from "@tiptap/extensions";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Bold, Code, Italic, List, ListOrdered, Quote, SquareCode } from "lucide-react";
import * as React from "react";
import { cn } from "@/lib/utils";

export type RichTextEditorHandle = { focus: () => void; clear: () => void; isEmpty: () => boolean };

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
      className={cn("flex size-7 items-center justify-center rounded text-ink-3 hover:bg-black/5 hover:text-ink dark:hover:bg-white/10 [&_svg]:size-3.5", active && "bg-black/8 text-ink dark:bg-white/15")}
    >
      {children}
    </button>
  );
}

/** Editor für Antworten, Notizen und Ticketbeschreibungen (Tiptap). Liefert bereinigbares HTML. */
export const RichTextEditor = React.forwardRef<RichTextEditorHandle, Props>(function RichTextEditor(
  { initialHtml = "", onChange, onSubmit, placeholder, ariaLabel, minHeight = 96, className, footer },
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
    extensions: [
      StarterKit.configure({ heading: false, horizontalRule: false, link: { openOnClick: false, autolink: true, defaultProtocol: "https" } }),
      Placeholder.configure({ placeholder: placeholder ?? "" }),
    ],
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
    }),
    [editor],
  );

  return (
    <div className={cn("flex flex-col", className)}>
      <div className="scroll-thin cursor-text overflow-y-auto" style={{ minHeight, maxHeight: "40vh" }} onClick={() => editor?.commands.focus()}>
        <EditorContent editor={editor} style={{ minHeight }} />
      </div>
      <div className="flex items-center gap-0.5 px-1.5 pb-1.5">
        {editor ? (
          <>
            <ToolbarButton editor={editor} name="bold" label="Fett (Strg+B)" run={(e) => e.chain().focus().toggleBold().run()}><Bold /></ToolbarButton>
            <ToolbarButton editor={editor} name="italic" label="Kursiv (Strg+I)" run={(e) => e.chain().focus().toggleItalic().run()}><Italic /></ToolbarButton>
            <ToolbarButton editor={editor} name="bulletList" label="Aufzählung" run={(e) => e.chain().focus().toggleBulletList().run()}><List /></ToolbarButton>
            <ToolbarButton editor={editor} name="orderedList" label="Nummerierte Liste" run={(e) => e.chain().focus().toggleOrderedList().run()}><ListOrdered /></ToolbarButton>
            <ToolbarButton editor={editor} name="blockquote" label="Zitat" run={(e) => e.chain().focus().toggleBlockquote().run()}><Quote /></ToolbarButton>
            <ToolbarButton editor={editor} name="code" label="Code im Text" run={(e) => e.chain().focus().toggleCode().run()}><Code /></ToolbarButton>
            <ToolbarButton editor={editor} name="codeBlock" label="Codeblock (SQL, Logs)" run={(e) => e.chain().focus().toggleCodeBlock().run()}><SquareCode /></ToolbarButton>
          </>
        ) : null}
        <div className="ml-auto flex items-center gap-2">{footer}</div>
      </div>
    </div>
  );
});
