/**
 * CSV text → one header→value object per row, every column kept.
 *
 * Follows RFC 4180: a quoted field may hold commas ("University of Education,
 * Lahore"), doubled quotes and line breaks. A leading BOM (Excel / Google Sheets
 * "UTF-8 CSV") is dropped so it never sticks to the first header. Blank lines
 * are skipped. Headers are kept as typed; the server matches them without
 * regard to case or spacing.
 */
export function parseCsvToRows(text: string): Record<string, string>[] {
  const records = parseCsvRecords(text.replace(/^﻿/, ''));
  if (records.length < 2) return [];
  const headers = records[0].map((h) => h.trim());
  const rows: Record<string, string>[] = [];
  for (const cols of records.slice(1)) {
    const row: Record<string, string> = {};
    headers.forEach((h, idx) => { if (h) row[h] = (cols[idx] ?? '').trim(); });
    rows.push(row);
  }
  return rows;
}

/** Split CSV text into records of fields, honouring quotes. Drops blank lines. */
export function parseCsvRecords(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let quoted = false;

  const endRecord = () => {
    record.push(field);
    if (record.some((f) => f.trim() !== '')) records.push(record);
    record = [];
    field = '';
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      record.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRecord();
    } else field += ch;
  }
  if (field !== '' || record.length) endRecord();
  return records;
}
