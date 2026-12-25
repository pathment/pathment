'use client';

import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import { Bold, Code, List, ListOrdered, Redo, SquareCode, Undo } from 'lucide-react';
import { docToPrompt, promptToHtml, type DocNode } from '@/lib/assessments/prompt';

/**
 * Writes a question the way applicants will see it: paragraphs, lists, bold and
 * code. It offers only what QuestionText can show, and hands back plain text
 * (see lib/assessments/prompt.ts), so nothing is lost between here and them.
 */
export function QuestionTextEditor({ value, onChange, placeholder }: { value: string; onChange: (text: string) => void; placeholder: string }) {
  const current = useRef(value);
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({ heading: false, italic: false, strike: false, underline: false, link: false, blockquote: false, horizontalRule: false }),
      Placeholder.configure({ placeholder }),
    ],
    content: promptToHtml(value),
    onUpdate: ({ editor: e }) => {
      current.current = docToPrompt(e.getJSON() as DocNode);
      onChange(current.current);
    },
    editorProps: { attributes: { class: 'text-sm text-slate-900 focus:outline-none', 'aria-label': placeholder, role: 'textbox', 'aria-multiline': 'true' } },
  });
  // Replaced from outside (an import): show the new text.
  useEffect(() => {
    if (!editor || value === current.current) return;
    current.current = value;
    editor.commands.setContent(promptToHtml(value), { emitUpdate: false });
  }, [editor, value]);
  const on = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: !!e?.isActive('bold'), code: !!e?.isActive('code'), bullet: !!e?.isActive('bulletList'), ordered: !!e?.isActive('orderedList'), block: !!e?.isActive('codeBlock'),
      undo: !!e?.can().undo(), redo: !!e?.can().redo(),
    }),
  });

  const tool = (label: string, icon: ReactNode, run: () => void, active?: boolean, disabled?: boolean) => (
    <button type="button" title={label} aria-label={label} aria-pressed={active} disabled={disabled} onMouseDown={(e) => e.preventDefault()} onClick={run}
      className={`grid h-8 w-8 place-items-center rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:opacity-40 ${active ? 'bg-brand-50 text-brand-700 dark:bg-brand-500/20 dark:text-brand-200' : 'text-slate-600 hover:bg-slate-200/70 dark:hover:bg-white/10'}`}>
      {icon}
    </button>
  );
  const run = () => editor!.chain().focus();
  return (
    <div className="mt-3 overflow-hidden rounded-lg border border-slate-200 bg-card focus-within:ring-2 focus-within:ring-brand-500">
      <div role="toolbar" aria-label="Question formatting" className="flex flex-wrap items-center gap-0.5 border-b border-slate-200 bg-slate-50 px-1.5 py-1 dark:bg-white/5">
        {editor && (
          <>
            {tool('Bold', <Bold className="h-4 w-4" />, () => run().toggleBold().run(), on?.bold)}
            {tool('Code in a sentence', <Code className="h-4 w-4" />, () => run().toggleCode().run(), on?.code)}
            <span className="mx-1 h-5 w-px bg-slate-200" />
            {tool('Numbered list', <ListOrdered className="h-4 w-4" />, () => run().toggleOrderedList().run(), on?.ordered)}
            {tool('Bullet list', <List className="h-4 w-4" />, () => run().toggleBulletList().run(), on?.bullet)}
            {tool('Code block', <SquareCode className="h-4 w-4" />, () => run().toggleCodeBlock().run(), on?.block)}
            <span className="mx-1 h-5 w-px bg-slate-200" />
            {tool('Undo', <Undo className="h-4 w-4" />, () => run().undo().run(), undefined, !on?.undo)}
            {tool('Redo', <Redo className="h-4 w-4" />, () => run().redo().run(), undefined, !on?.redo)}
          </>
        )}
      </div>
      <div className="question-editor max-h-96 overflow-y-auto px-1.5 py-1" style={{ '--editor-min-height': '4.5rem' } as CSSProperties}><EditorContent editor={editor} /></div>
    </div>
  );
}
