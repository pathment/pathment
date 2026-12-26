const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

/** Addresses typed or pasted together: commas, semicolons, spaces or lines apart, or "Name <a@b.c>". */
export function parseEmails(text: string): { emails: string[]; invalid: string[] } {
  const parts = text.replace(/[^,;\n<>]*<([^<>]*)>/g, ' $1 ').split(/[\s,;]+/).filter(Boolean).map((p) => p.toLowerCase());
  const all = [...new Set(parts)];
  return { emails: all.filter((p) => EMAIL.test(p)), invalid: all.filter((p) => !EMAIL.test(p)) };
}
