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

/** Whether a row reads as column names for a table `width` cells wide. One repeated name is allowed in a wide row
 *  (two columns both called 金额), never in a narrow one. */
const isHeader = (r: string[], width: number) => {
  const f = filled(r);
  const repeats = f.length - new Set(f).size;
  return f.length >= Math.max(2, Math.ceil(width / 2)) && f.every((x) => !isNumber(x)) && (repeats === 0 || (repeats === 1 && f.length >= 3));
};

/** Column names made unique: a repeated name gets its position, 金额 and 金额 (4). Empty names become #n. */
const uniqueNames = (row: string[]) => {
  const names = row.map((h, i) => h.trim() || `#${i + 1}`);
  return names.map((h, i) => (names.indexOf(h) === i ? h : `${h} (${i + 1})`));
};

/** Every table in a sheet. A table ends at a title or note line (one filled cell) that is followed by another header or
 *  by nothing but notes. */
export function tablesOf(sheet: Sheet): BookTable[] {
  const out = headedTables(sheet);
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

/** The tables of a sheet that start at a row of column names. */
function headedTables(sheet: Sheet): BookTable[] {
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
    // Total rows are not data (adding them would count every row twice), but each is kept with the rows it closes, so
    // the program can check it: rows since the previous total row.
    const kept: string[][] = [];
    const totalRows: string[][] = [];
    const spans: { from: number; to: number }[] = [];
    let from = 0;
    for (const r of body.slice(0, end)) {
      if (isTotal(r)) {
        totalRows.push(r);
        spans.push({ from, to: kept.length });
        from = kept.length;
      } else kept.push(r);
    }
    const grid = tidy([rest[at], ...kept, ...totalRows]);
    // Data under a column without a name is kept under its position, so no cell is lost.
    const headers = uniqueNames(grid[0]);
    const cells = (r: string[]) => headers.map((_, i) => r[i] ?? '');
    // The lines above the column names: the table's title (the first) and the unit it is in, just above (£ million,
    // per cent, 万元).
    const lines = rest
      .slice(0, at)
      .map((r) => filled(r).join(' ').trim())
      .filter((x) => x && !/^[\d\s.,%-]+$/.test(x))
      .map((x) => x.slice(0, 120));
    const title = [...new Set([...lines.slice(0, 1), ...lines.slice(-3)])];
    if (kept.length >= 1) {
      out.push({
        name: out.length ? `${sheet.name} (${out.length + 1})` : sheet.name,
        ...(title.length ? { title } : {}),
        headers,
        rows: grid.slice(1, 1 + kept.length).map(cells),
        ...(totalRows.length
          ? { totals: grid.slice(1 + kept.length).map((r, k) => ({ label: filled(r)[0] ?? '', cells: cells(r), ...spans[k] })) }
          : {}),
      });
    }
    rest = body.slice(end);
  }
  return out;
}

const SUMMARY = /汇总|总览|概览|summary|overview/i;
const DETAIL = /明细|清单|流水|detail|ledger|transactions/i;
/** The most rows with numbers a summary made of formulas has; a longer sheet is detail that looks values up. */
const SHORT = 40;

/** A sheet written to be read: sections with their own title lines between rows, not one table. A detail table with
 *  note lines between its rows is not one: it has a single row of three or more column names, and its notes are few
 *  next to its rows. A neat table is one too when its name says it sums up the others (汇总, summary), or when its
 *  numbers are formulas that read other sheets, in a sheet too short to be detail. */
export function readsAsReport(sheet: Sheet): boolean {
  if (SUMMARY.test(sheet.name) && !DETAIL.test(sheet.name)) return true;
  const numbers = sheet.rows.reduce((n, r) => n + r.filter((x) => x.trim() !== '' && isNumber(x)).length, 0);
  const withNumbers = sheet.rows.filter((r) => r.some((x) => x.trim() !== '' && isNumber(x))).length;
  const linked = sheet.linked ?? 0;
  if (linked >= 2 && linked * 3 >= numbers && withNumbers <= SHORT) return true;
  const single = sheet.rows.map((r) => filled(r).length === 1);
  const first = single.indexOf(false);
  const last = single.lastIndexOf(false);
  const sections = single.filter((x, i) => x && i > first && i < last).length;
  if (sections < 2 || sections * 4 < single.filter((x) => !x).length) return false;
  const headed = headedTables(sheet);
  return !(headed.length === 1 && headed[0].headers.length >= 3);
}

/** Figures that say something when they recur in another sheet: with decimals, or four digits or more. */
const telling = (x: string) => /^-?\d+\.\d+$|^-?\d{4,}$/.test(x.trim().replace(/,/g, ''));
const figuresOf = (sheet: Sheet) => new Set(sheet.rows.flat().filter(telling).map((x) => x.trim().replace(/,/g, '')));
/** Share of a sheet's telling figures that must recur in other sheets, and the fewest figures that counts for. */
const RESTATED = 0.9;
const FEWEST = 12;

/**
 * When no sheet reads as a summary: the short sheet whose figures are nearly all written again in two or more other
 * sheets, as a summary of published tables is (such workbooks keep values, not the formulas that would say so). The
 * one that restates the most; the first of equals. Null when none does.
 */
export function restating(sheets: Sheet[]): number | null {
  const sets = sheets.map(figuresOf);
  let best: number | null = null;
  let most = 0;
  for (let i = 0; i < sheets.length; i++) {
    const mine = [...sets[i]];
    const rows = sheets[i].rows.filter((r) => r.some(isNumber)).length;
    if (mine.length < FEWEST || rows > SHORT) continue;
    const from = new Set<number>();
    let found = 0;
    for (const v of mine) {
      const where = sets.flatMap((o, j) => (j !== i && o.has(v) ? [j] : []));
      if (where.length) found++;
      where.forEach((j) => from.add(j));
    }
    const share = found / mine.length;
    if (share >= RESTATED && from.size >= 2 && share > most) {
      best = i;
      most = share;
    }
  }
  return best;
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

/** Where the report's text holds a number someone typed into a sheet, with no formula: [start, end) spans. Each line of
 *  the text that is a row of a sheet whose cells are known (an .xlsx file keeps its formulas) gives the cells of that
 *  row typed in. A line written the same in several rows counts a cell only when it is typed in all of them. None for
 *  sheets read without their formulas (CSV, .xls, OpenDocument). */
export function typedSpans(text: string, sheets: Sheet[]): [number, number][] {
  const rows = new Map<string, boolean[]>();
  for (const s of sheets) {
    const entered = s.entered;
    if (!entered) continue;
    (s.shown ?? s.rows).forEach((r, i) => {
      const at = r.flatMap((x, c) => (x.trim() !== '' ? [c] : []));
      const line = at.map((c) => r[c].trim().replace(/\s*\n\s*/g, ' ')).join('\t');
      if (!line) return;
      const typed = at.map((c) => entered[i]?.[c] === 'v');
      const had = rows.get(line);
      rows.set(line, had ? had.map((t, k) => t && typed[k]) : typed);
    });
  }
  const out: [number, number][] = [];
  let pos = 0;
  for (const line of text.split('\n')) {
    const typed = rows.get(line);
    let start = pos;
    if (typed)
      line.split('\t').forEach((cell, k) => {
        if (typed[k]) out.push([start, start + cell.length]);
        start += cell.length + 1;
      });
    pos += line.length + 1;
  }
  return out;
}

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

/** Why a sheet of the workbook gives no data table. */
export type Skipped = { sheet: string; why: 'empty' | 'header_only' | 'reads_as_report' | 'no_table' | 'set_aside' };
export type Book = { report: number | null; reports: number[]; tables: BookTable[]; skipped: Skipped[] };

/** The report sheet (the fullest one written to be read, or the one asked for) and the tables of the data sheets. A
 *  sheet that reads as a report is never data: its numbers are statements, not the source. Every other sheet that
 *  gives no table is listed with the reason. */
export function readBook(sheets: Sheet[], chosen?: number | null): Book {
  const written = sheets.flatMap((s, i) => (readsAsReport(s) ? [i] : []));
  const restated = written.length ? null : restating(sheets);
  const reports = restated === null ? written : [restated];
  const fullest = [...reports].sort((a, b) => sheetText(sheets[b]).length - sheetText(sheets[a]).length)[0] ?? null;
  const report = chosen === undefined ? fullest : chosen;
  const tables: BookTable[] = [];
  const skipped: Skipped[] = [];
  sheets.forEach((s, i) => {
    if (i === report) return;
    const why = (w: Skipped['why']) => skipped.push({ sheet: s.name, why: w });
    if (reports.includes(i)) return why('reads_as_report');
    const found = tablesOf(s);
    if (found.length) return tables.push(...found);
    const rows = s.rows.filter((r) => filled(r).length > 0);
    why(!rows.length ? 'empty' : rows.length === 1 || rows.slice(1).every((r) => isTotal(r)) ? 'header_only' : 'no_table');
  });
  return { report, reports, tables, skipped };
}

/** What a sheet is in a full review: a summary whose numbers are checked, data they are checked against, or not used. */
export type Role = 'summary' | 'data' | 'skip';
/** The most numbers a full review checks with the model; the rest are listed as not checked. */
export const BOOK_CAP = 40;
/** Numbers per request. */
export const BOOK_BATCH = 10;

/** The program's roles: sheets written to be read are summaries, sheets with a table are data, the rest unused. */
export function defaultRoles(sheets: Sheet[], report?: number | null): Role[] {
  const { report: r, reports } = readBook(sheets, report);
  return sheets.map((s, i) => (i === r || reports.includes(i) ? 'summary' : tablesOf(s).length ? 'data' : 'skip'));
}

/** A workbook by roles: the text of its summary sheets as one report (each under its name when there are several),
 *  the tables of its data sheets, and every sheet that gives neither, with the reason. A summary is never data. */
export function byRoles(sheets: Sheet[], roles: Role[]) {
  const summaries = sheets.flatMap((s, i) => (roles[i] === 'summary' && s.rows.length ? [i] : []));
  const text = summaries.map((i) => (summaries.length > 1 ? `【${sheets[i].name}】\n\n` : '') + sheetText(sheets[i])).join('\n');
  const tables: BookTable[] = [];
  const skipped: Skipped[] = [];
  sheets.forEach((s, i) => {
    if (roles[i] === 'summary') return;
    const found = roles[i] === 'data' ? tablesOf(s) : [];
    if (found.length) return tables.push(...found);
    const rows = s.rows.filter((r) => filled(r).length > 0);
    skipped.push({
      sheet: s.name,
      why: !rows.length
        ? 'empty'
        : rows.length === 1 || rows.slice(1).every((r) => isTotal(r))
          ? 'header_only'
          : roles[i] === 'skip' && readsAsReport(s)
            ? 'reads_as_report'
            : roles[i] === 'skip' && tablesOf(s).length
              ? 'set_aside'
              : 'no_table',
    });
  });
  return { text, tables, skipped, summaries };
}

/** How many numbers a full review checks and about how many model requests that takes: `numbers` is what the review
 *  would check (the numbers the engine finds, without dates, codes, list numbers, rates, notes, text and the ones its
 *  rules leave out), up to BOOK_CAP; one summary request; two requests for each ten (most tens have a number the
 *  model is asked about once more); and a second reading for about a third of the tens. */
export function reviewPlan(numbers: number, tables: BookTable[]) {
  const checked = Math.min(numbers, BOOK_CAP);
  const batches = Math.ceil(checked / BOOK_BATCH);
  const calls = checked ? 1 + 2 * batches + Math.ceil(batches / 3) : 0;
  const totals = tables.reduce((n, t) => n + (t.totals?.length ?? 0), 0);
  return { numbers, checked, calls, totals };
}

/** The sheets left out of the data, in words: 「专票」（只有表头） */
export function skippedText(skipped: Skipped[], lang: 'en' | 'zh'): string {
  const why = {
    empty: ['empty', '空表'],
    header_only: ['column names only, no rows', '只有表头，没有数据行'],
    reads_as_report: ['written like a report, so not used as data', '像说明或汇总，不当作数据'],
    no_table: ['no row of column names or numbers found', '没找到列名或数字'],
    set_aside: ['set aside', '已设为不用'],
  } as const;
  const list = skipped.map((s) => (lang === 'zh' ? `「${s.sheet}」（${why[s.why][1]}）` : `“${s.sheet}” (${why[s.why][0]})`));
  return lang === 'zh'
    ? `另有 ${skipped.length} 张工作表没有当作数据：${list.join('、')}。`
    : `${skipped.length} more sheet(s) are not used as data: ${list.join(', ')}.`;
}
