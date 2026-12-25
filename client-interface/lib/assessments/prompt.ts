/**
 * A question's text, read as blocks: paragraphs, lists and code.
 *
 * Questions are stored as plain text with a few marks a person could type
 * themselves (`1.` and `-` lists, **bold**, `code`, ``` fences), never as HTML:
 * the AI scorer, the JSON import and every question written before the editor
 * existed read the same field. Code that nobody fenced is still recognised, so
 * pasted pseudocode keeps its indentation. Underscores mean nothing here on
 * purpose: `save_registration` is a name, not italics.
 */

export type PromptPart =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'list'; ordered: boolean; start: number; items: string[]; text: string };

export interface InlinePart { kind: 'text' | 'bold' | 'code'; text: string }

const CODE_LINE = /(^\s{2,}\S)|[=;{}[\]]|\(\)|^\s*(for|if|else|elif|while|return|print|def|function|let|const|var|end)\b/;
const ITEM = /^(\s*)([-*•]|(\d{1,3})[.)])\s+(\S.*)$/;
const FENCE = /^\s*```/;

/** Lines are code when every one is short and looks like code, and none reads as a sentence. */
function looksLikeCode(lines: string[]): boolean {
  const real = lines.filter((l) => l.trim());
  if (!real.length) return false;
  return real.every((l) => {
    const t = l.trim();
    const block = /^(for|if|else|elif|while|def|function)\b.*:$/.test(t); // "for n in xs:" opens a block
    return l.length <= 80 && CODE_LINE.test(l) && (block || !/[.?!:]$/.test(t)) && !/^[A-Z][a-z]+( [a-z]+){4,}/.test(t);
  });
}

const list = (ordered: boolean, start: number, items: string[]): PromptPart => ({ kind: 'list', ordered, start, items, text: items.join('\n') });

/** One paragraph (no blank lines): a lead-in may run straight into a list or into code. */
function paragraph(lines: string[]): PromptPart[] {
  const at = lines.findIndex((l) => ITEM.test(l));
  if (at < 0) {
    if (looksLikeCode(lines)) return [{ kind: 'code', text: lines.join('\n') }];
    if (lines.length > 1 && /:$/.test(lines[0].trim()) && looksLikeCode(lines.slice(1))) {
      return [{ kind: 'text', text: lines[0] }, { kind: 'code', text: lines.slice(1).join('\n') }];
    }
    return [{ kind: 'text', text: lines.join('\n') }];
  }
  const out: PromptPart[] = at > 0 ? paragraph(lines.slice(0, at)) : [];
  const first = lines[at].match(ITEM)!;
  const ordered = !!first[3];
  const items: string[] = [];
  let i = at;
  for (; i < lines.length; i += 1) {
    const m = lines[i].match(ITEM);
    if (m && !!m[3] === ordered && m[1].length <= first[1].length) items.push(m[4]);
    else if (/^\s/.test(lines[i])) items[items.length - 1] += `\n${lines[i].trim()}`; // the rest of the point above
    else break;
  }
  out.push(list(ordered, ordered ? Number(first[3]) : 1, items));
  return i < lines.length ? [...out, ...paragraph(lines.slice(i))] : out;
}

export function promptParts(prompt: string): PromptPart[] {
  const lines = String(prompt || '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd());
  const out: PromptPart[] = [];
  let para: string[] = [];
  let guessed = false; // the last block is code we recognised, not code somebody fenced
  const flush = () => {
    if (!para.length) return;
    for (const part of paragraph(para)) {
      const last = out[out.length - 1];
      if (part.kind === 'code' && guessed && last?.kind === 'code') last.text += `\n\n${part.text}`;
      else if (part.kind === 'list' && last?.kind === 'list' && part.ordered === last.ordered && (!part.ordered || part.start === last.start + last.items.length)) {
        last.items.push(...part.items); last.text = last.items.join('\n');
      } else out.push(part);
      guessed = part.kind === 'code';
    }
    para = [];
  };
  for (let i = 0; i < lines.length; i += 1) {
    if (FENCE.test(lines[i])) {
      flush();
      const code: string[] = [];
      for (i += 1; i < lines.length && !FENCE.test(lines[i]); i += 1) code.push(lines[i]);
      if (code.some((l) => l.trim())) { out.push({ kind: 'code', text: code.join('\n') }); guessed = false; }
    } else if (!lines[i].trim()) flush();
    else para.push(lines[i]);
  }
  flush();
  return out;
}

/** **bold** and `code` inside a line. */
export function inlineParts(text: string): InlinePart[] {
  return text.split(/((?<!\d)\*\*(?=\S)[^*\n]*[^*\s]\*\*|`[^`\n]+`)/).filter(Boolean).map((s): InlinePart => {
    if (s.length > 4 && s.startsWith('**') && s.endsWith('**')) return { kind: 'bold', text: s.slice(2, -2) };
    if (s.length > 2 && s.startsWith('`') && s.endsWith('`')) return { kind: 'code', text: s.slice(1, -1) };
    return { kind: 'text', text: s };
  });
}

/** The question on one line, without its marks: lists of questions, previews. */
export function promptPlain(prompt: string): string {
  return promptParts(prompt)
    .map((p) => (p.kind === 'code' ? p.text : inlineParts(p.text).map((s) => s.text).join('')))
    .join(' ').replace(/\s+/g, ' ').trim();
}

// ── The editor: text in, text out ─────────────────────────────────────────────

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inlineHtml = (s: string) => inlineParts(s)
  .map((p) => { const t = esc(p.text).replace(/\n/g, '<br>'); return p.kind === 'bold' ? `<strong>${t}</strong>` : p.kind === 'code' ? `<code>${t}</code>` : t; })
  .join('');

/** The stored text as what the editor opens with. */
export function promptToHtml(prompt: string): string {
  return promptParts(prompt).map((p) => {
    if (p.kind === 'code') return `<pre><code>${esc(p.text)}</code></pre>`;
    if (p.kind === 'text') return `<p>${inlineHtml(p.text)}</p>`;
    const items = p.items.map((it) => `<li><p>${inlineHtml(it)}</p></li>`).join('');
    return p.ordered ? `<ol start="${p.start}">${items}</ol>` : `<ul>${items}</ul>`;
  }).join('');
}

/** The part of the editor's document this reads. */
export interface DocNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string }[];
  content?: DocNode[];
}

function inlineText(node: DocNode): string {
  return (node.content || []).map((n) => {
    if (n.type === 'hardBreak') return '\n';
    const text = n.text || '';
    const mark = n.marks?.some((m) => m.type === 'code') ? '`' : n.marks?.some((m) => m.type === 'bold') ? '**' : '';
    const core = text.trim();
    if (!mark || !core) return text;
    // Spaces stay outside the marks, or they would not read as marks again.
    return text.replace(core, () => `${mark}${core}${mark}`);
  }).join('').trim();
}

/** What the editor holds, as the text to store. */
export function docToPrompt(doc: DocNode): string {
  const blocks: string[] = [];
  const walk = (nodes: DocNode[]) => nodes.forEach((n) => {
    if (n.type === 'codeBlock') {
      const code = (n.content || []).map((c) => c.text || '').join('').replace(/\s+$/, '');
      if (code.trim()) blocks.push(`\`\`\`\n${code}\n\`\`\``);
    } else if (n.type === 'bulletList' || n.type === 'orderedList') {
      let number = Number(n.attrs?.start) || 1;
      let lines: string[] = [];
      const flush = () => { if (lines.length) blocks.push(lines.join('\n')); lines = []; };
      (n.content || []).forEach((item) => {
        const own = (item.content || []).filter((c) => c.type === 'paragraph').map(inlineText).filter(Boolean).join('\n');
        if (own) { lines.push(`${n.type === 'orderedList' ? `${number}.` : '-'} ${own.replace(/\n+/g, '\n   ')}`); number += 1; }
        const rest = (item.content || []).filter((c) => c.type !== 'paragraph');
        if (rest.length) { flush(); walk(rest); }
      });
      flush();
    } else {
      const text = inlineText(n);
      if (text) blocks.push(text);
    }
  });
  walk(doc.content || []);
  return blocks.join('\n\n');
}
