/**
 * A question's text split into paragraphs, each marked as prose or code, so a
 * snippet of pseudocode inside a question shows in a monospace block with its
 * indentation kept, instead of running together with the sentences around it.
 */

export interface PromptPart { kind: 'text' | 'code'; text: string }

const CODE_LINE = /(^\s{2,}\S)|[=;{}[\]]|\(\)|^\s*(for|if|else|elif|while|return|print|def|function|let|const|var|end)\b/;

/** A paragraph is code when every line is short and looks like code, and none reads as a sentence. */
function looksLikeCode(para: string): boolean {
  const lines = para.split('\n').filter((l) => l.trim());
  if (!lines.length) return false;
  return lines.every((l) => {
    const t = l.trim();
    const block = /^(for|if|else|elif|while|def|function)\b.*:$/.test(t); // "for n in xs:" opens a block
    return l.length <= 80 && CODE_LINE.test(l) && (block || !/[.?!:]$/.test(t)) && !/^[A-Z][a-z]+( [a-z]+){4,}/.test(t);
  });
}

export function promptParts(prompt: string): PromptPart[] {
  return String(prompt || '')
    .replace(/\r\n/g, '\n')
    .split(/\n\s*\n/)
    .map((p) => p.replace(/^\n+|\s+$/g, ''))
    .filter((p) => p.trim())
    .map((p) => ({ kind: looksLikeCode(p) ? 'code' : 'text', text: p }) as PromptPart);
}
