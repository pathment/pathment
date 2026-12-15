import type { AbsencePerson } from '../types/absence-credits';

/** Names are typed by people: one starting with = + - @ would run as a formula when a spreadsheet opens it. */
function cell(value: string | number): string {
  const text = typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? `'${value}` : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
const decimal = (minor: number) => (minor / 100).toFixed(2);

/** One row per person, clan and currency, so a column of amounts is always one currency per row. */
export function peopleCsv(rows: AbsencePerson[]): string {
  const lines: (string | number)[][] = [['Mentee', 'Program', 'Clan', 'In clan', 'Absences', 'Credits left', 'Currency', 'Owed now', 'Collected', 'Waived']];
  for (const p of rows) {
    const codes = [...new Set([...Object.keys(p.owed), ...Object.keys(p.collected), ...Object.keys(p.waived)])];
    for (const code of codes.length ? codes : ['']) {
      lines.push([p.name, p.programName || '', p.clanName, p.inClan ? 'Yes' : 'No', p.absences, p.creditsLeft, code, decimal(p.owed[code] || 0), decimal(p.collected[code] || 0), decimal(p.waived[code] || 0)]);
    }
  }
  return lines.map((line) => line.map(cell).join(',')).join('\r\n');
}

export function saveCsv(content: string, filename: string) {
  const url = URL.createObjectURL(new Blob([`﻿${content}`], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
