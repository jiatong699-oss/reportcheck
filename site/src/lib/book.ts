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
  // A sheet with no row of column names, such as one that only lists numbers: the rows that hold a number are kept,
  // with columns named by position, so its numbers can still be found and added up.
  const numbers = sheet.rows.filter((r) => filled(r).some(isNumber));
  if (!out.length && numbers.length >= 2) {
    const table = tidy(numbers.filter((r) => !isTotal(r)));
    const headers = (table[0] ?? []).map((_, i) => `#${i + 1}`);
    out.push({ name: sheet.name, headers, rows: table.map((r) => headers.map((_, i) => r[i] ?? '')) });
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

/** The sheet number that means "every table of the workbook" as the data. */
export const WHOLE = -1;

type FileLike = { name: string; size: number; lastModified: number };
/** Whether two picked files are the same file. */
export const sameFile = (a?: FileLike | null, b?: FileLike | null) =>
  !!a && !!b && a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;

/** A workbook that is both the report (one of its sheets) and the data (its other tables): shown as one card. */
export const oneWorkbook = (m: { csvSource?: { kind: string; sheet?: number }; reportSheet?: number }) =>
  m.csvSource?.kind === 'xlsx' && m.csvSource.sheet === WHOLE && m.reportSheet !== undefined;

/** The report sheet of a workbook used as both: the one asked for, the fullest sheet written to be read, or the first
 *  sheet with anything on it. */
export function reportSheetOf(sheets: Sheet[], wanted?: number): number {
  if (wanted !== undefined && sheets[wanted]?.rows.length) return wanted;
  const { report } = readBook(sheets);
  return report ?? Math.max(0, sheets.findIndex((s) => s.rows.length > 0));
}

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
