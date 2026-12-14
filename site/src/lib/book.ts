// A whole workbook: which sheet is the report, and the tables the other sheets hold. Title lines, total rows and
// notes are left out, and a second table further down a sheet becomes a table of its own, so adding up a column
// counts every row once. Plain module: site/scripts/book-test.mjs imports it directly.
import type { BookTable } from '../types';
import { tidy, type Sheet } from './xlsx.ts';

const filled = (r: string[]) => r.filter((x) => x.trim() !== '');
const NUMBER = /^[-+−(]?[$€£¥]?\s?[\d,]*\.?\d+%?\)?$/;
const isNumber = (x: string) => NUMBER.test(x.trim());
const TOTAL = /^(合计|总计|小计|共计|总和|(grand |sub)?totals?)\s*([(（:：].*)?$|[^0-9]{0,20}(合计|总计|小计)\s*([(（].*)?$/i;
/** A row of totals: its first filled cell says so. */
export const isTotal = (r: string[]) => TOTAL.test(filled(r)[0]?.trim() ?? '');

/** Whether a row reads as column names for a table `width` cells wide. */
const isHeader = (r: string[], width: number) => {
  const f = filled(r);
  return f.length >= Math.max(2, Math.ceil(width / 2)) && f.every((x) => !isNumber(x)) && new Set(f).size === f.length;
};

/** Every table in a sheet. A table ends at a title or note line (one filled cell) that is followed by another header or
 *  by nothing but notes. */
export function tablesOf(sheet: Sheet): BookTable[] {
  const out: BookTable[] = [];
  let rest = sheet.rows;
  while (rest.length >= 2) {
    const width = Math.max(0, ...rest.map((r) => filled(r).length));
    const at = rest.findIndex((r) => isHeader(r, width));
    if (at < 0) break;
    const body = rest.slice(at + 1);
    let end = body.length;
    for (let i = 0; i < body.length; i++) {
      if (filled(body[i]).length !== 1 || filled(rest[at]).length < 3) continue;
      const next = body.slice(i + 1).find((r) => filled(r).length > 1);
      if (!next || isHeader(next, filled(next).length)) {
        end = i;
        break;
      }
    }
    const table = tidy([rest[at], ...body.slice(0, end).filter((r) => !isTotal(r))]);
    // Data under a column without a name is kept under its position, so no cell is lost.
    const headers = table[0].map((h, i) => h.trim() || `#${i + 1}`);
    if (table.length >= 2 && new Set(headers).size === headers.length) {
      out.push({
        name: out.length ? `${sheet.name} (${out.length + 1})` : sheet.name,
        headers,
        rows: table.slice(1).map((r) => headers.map((_, i) => r[i] ?? '')),
      });
    }
    rest = body.slice(end);
  }
  return out;
}

/** A sheet written to be read: sections with their own title lines between rows, not one table. */
export function readsAsReport(sheet: Sheet): boolean {
  const single = sheet.rows.map((r) => filled(r).length === 1);
  const first = single.indexOf(false);
  const last = single.lastIndexOf(false);
  return single.filter((x, i) => x && i > first && i < last).length >= 2;
}

/** The sheet as report text: one paragraph per row, cells separated by tabs, numbers as the sheet shows them. */
export const sheetText = (sheet: Sheet) =>
  (sheet.shown ?? sheet.rows)
    .map((r) =>
      filled(r)
        .map((x) => x.trim().replace(/\s*\n\s*/g, ' '))
        .join('\t'),
    )
    .filter(Boolean)
    .join('\n\n') + '\n';

export type Book = { report: number | null; reports: number[]; tables: BookTable[] };

/** The report sheet (the fullest one written to be read, or the one asked for) and the tables of the data sheets. A
 *  sheet that reads as a report is never data: its numbers are statements, not the source. */
export function readBook(sheets: Sheet[], chosen?: number | null): Book {
  const reports = sheets.flatMap((s, i) => (readsAsReport(s) ? [i] : []));
  const fullest = [...reports].sort((a, b) => sheetText(sheets[b]).length - sheetText(sheets[a]).length)[0] ?? null;
  const report = chosen === undefined ? fullest : chosen;
  const tables = sheets.flatMap((s, i) => (i === report || reports.includes(i) ? [] : tablesOf(s)));
  return { report, reports, tables };
}
