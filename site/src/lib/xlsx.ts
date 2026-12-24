// Excel workbooks (.xlsx) as tables, read in the browser with no dependencies: each worksheet becomes rows of text
// the way Excel shows them when it saves a CSV (numbers without grouping, percentages with %, dates as
// YYYY-MM-DD, formula cells as their saved result). Plain module: site/scripts/import-test.mjs imports it directly.
import { readEntry } from './zip.ts';

/** rows: the values as stored, for calculating. shown: the same cells with the decimal places their number format
 *  shows (0.00 → 2), the way a reader sees the sheet; used when the sheet is the report. linked: how many of its number
 *  cells are formulas that read another sheet, as a summary's are. entered: for each number cell, 'f' when it is a
 *  formula and 'v' when its value was typed in ('' for any other cell), in the shape of rows; only from a file that
 *  keeps formulas (.xlsx). */
export type Sheet = { name: string; rows: string[][]; shown?: string[][]; linked?: number; entered?: string[][] };

const MAX_CELLS = 300_000;
const P = '(?:[\\w.-]+:)?'; // optional namespace prefix, e.g. <x:c>

export const unescape = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    const k = e.toLowerCase();
    if (k.startsWith('#x')) return String.fromCodePoint(parseInt(k.slice(2), 16));
    if (k.startsWith('#')) return String.fromCodePoint(parseInt(k.slice(1), 10));
    return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[k];
  });
const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
const all = (text: string, re: RegExp) => Array.from(text.matchAll(re));

/** Concatenated text runs of a shared or inline string, without phonetic guides. */
function runs(xml: string): string {
  const body = xml.replace(new RegExp(`<${P}rPh\\b[\\s\\S]*?</${P}rPh>`, 'g'), '');
  return all(body, new RegExp(`<${P}t\\b[^>]*?(?:/>|>([\\s\\S]*?)</${P}t>)`, 'g'))
    .map((m) => unescape(m[1] ?? ''))
    .join('');
}

export type Kind = 'number' | 'percent' | 'date' | 'time';
export const BUILTIN: Record<number, Kind> = {
  9: 'percent',
  10: 'percent',
  18: 'time',
  19: 'time',
  20: 'time',
  21: 'time',
  45: 'time',
  46: 'time',
  47: 'time',
};
for (const id of [14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58]) BUILTIN[id] = 'date';

export function kindOfCode(code: string): Kind {
  const bare = code
    .replace(/"[^"]*"/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\\./g, '')
    .toLowerCase();
  if (bare.includes('%')) return 'percent';
  if (bare === 'general') return 'number';
  if (/[dy]/.test(bare) || (/m/.test(bare) && !/[hs]/.test(bare))) return 'date';
  if (/[hs]/.test(bare)) return 'time';
  return 'number';
}

/** Decimal places a number format shows: 0.00 → 2, #,##0 → 0, 0.0% → 1; null for General, fractions and exponents. */
export function decimalsOf(code: string): number | null {
  const first = code
    .split(';')[0]
    .replace(/"[^"]*"/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/[\\_*]./g, '');
  if (/general|e[+-]|\//i.test(first)) return null;
  const m = /[0#?][0#?,]*(?:\.([0#?]*))?/.exec(first);
  return m ? (m[1]?.length ?? 0) : null;
}
const BUILTIN_DECIMALS: Record<number, number> = { 1: 0, 2: 2, 3: 0, 4: 2, 5: 0, 6: 0, 7: 2, 8: 2, 9: 0, 10: 2 };
for (const id of [37, 38, 41, 42]) BUILTIN_DECIMALS[id] = 0;
for (const id of [39, 40, 43, 44]) BUILTIN_DECIMALS[id] = 2;

export type Format = { kind: Kind; decimals: number | null };

/** Number format for each cell style index (the s attribute). */
function styleFormats(xml: string): Format[] {
  const custom = new Map<number, string>();
  for (const m of all(xml, new RegExp(`<${P}numFmt\\b[^>]*>`, 'g'))) {
    const id = Number(attr(m[0], 'numFmtId'));
    const code = attr(m[0], 'formatCode');
    if (Number.isFinite(id) && code !== undefined) custom.set(id, unescape(code));
  }
  const xfs = new RegExp(`<${P}cellXfs\\b[^>]*>([\\s\\S]*?)</${P}cellXfs>`).exec(xml)?.[1] ?? '';
  return all(xfs, new RegExp(`<${P}xf\\b[^>]*>`, 'g')).map((m) => {
    const id = Number(attr(m[0], 'numFmtId') ?? 0);
    const code = custom.get(id);
    return code !== undefined
      ? { kind: kindOfCode(code), decimals: decimalsOf(code) }
      : { kind: BUILTIN[id] ?? 'number', decimals: BUILTIN_DECIMALS[id] ?? null };
  });
}

/** The number a cell means, without the noise of binary arithmetic: a formula that adds 7310.06 from parts saves
 *  7310.059999999979, which reads 7310.06. The shortest form within a millionth of a millionth of the value is kept;
 *  whole numbers and anything else keep up to 15 significant digits, as Excel saves them. */
export function plain(n: number): string {
  let r = Number(n.toPrecision(15));
  if (!Number.isInteger(r))
    for (let p = 1; p < 15; p++) {
      const c = Number(n.toPrecision(p));
      if (Math.abs(c - n) <= Math.abs(n) * 1e-12) {
        r = c;
        break;
      }
    }
  return Object.is(r, -0) ? '0' : String(r);
}

/** Text with every long decimal written without binary noise: 7310.05999999998 → 7310.06. For text saved by an older
 *  reader. */
export const withoutNoise = (s: string) => s.replace(/-?\d+\.\d{10,}/g, (m) => plain(Number(m)));

/** The number with exactly `d` decimal places, rounded half away from zero as Excel shows it: 4816 → 4816.00. */
export function fixed(n: number, d: number): string {
  const s = plain(n);
  if (/e/i.test(s)) return plain(Number(Number(s).toFixed(d)));
  const neg = s.startsWith('-');
  const [whole, frac = ''] = (neg ? s.slice(1) : s).split('.');
  const scaled = BigInt(whole + frac.padEnd(d + 1, '0').slice(0, d + 1));
  const q = scaled / 10n + (scaled % 10n >= 5n ? 1n : 0n);
  const digits = q.toString().padStart(d + 1, '0');
  const text = d ? `${digits.slice(0, -d)}.${digits.slice(-d)}` : digits;
  return neg && q !== 0n ? '-' + text : text;
}

const pad = (n: number) => String(n).padStart(2, '0');
function serialDate(serial: number, date1904: boolean, kind: Kind): string {
  let s = serial + (date1904 ? 1462 : 0);
  if (!date1904 && s < 60) s += 1; // Excel counts a 29 February 1900 that never was
  const ms = Math.round((s - 25569) * 86400000);
  const d = new Date(ms);
  const date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const secs = d.getUTCSeconds();
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}${secs ? ':' + pad(secs) : ''}`;
  if (kind === 'time' && serial < 1) return time;
  return ms % 86400000 === 0 ? date : `${date} ${time}`;
}

/** A stored number as text; with `decimals`, as many decimal places as the cell's format shows. */
export function formatNumber(v: string, kind: Kind, date1904: boolean, decimals: number | null = null): string {
  const n = Number(v);
  if (!Number.isFinite(n) || v.trim() === '') return v;
  const text = (x: number) => (decimals === null ? plain(x) : fixed(x, decimals));
  if (kind === 'percent') return text(n * 100) + '%';
  if (kind === 'date' || kind === 'time') return serialDate(n, date1904, kind);
  return text(n);
}

function columnIndex(ref: string | undefined): number | null {
  const letters = ref ? /^([A-Z]+)/i.exec(ref)?.[1] : undefined;
  if (!letters) return null;
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function sheetRows(xml: string, shared: string[], formats: Format[], date1904: boolean, budget: { cells: number }) {
  const rows: string[][] = [];
  const shown: string[][] = [];
  // Formulas shared down a column are written once, on their first cell, and referred to by number on the others.
  const formulas = new Map<string, string>();
  const entered: string[][] = [];
  let numbers = false;
  let linked = 0;
  let next = 0;
  for (const row of all(xml, new RegExp(`<${P}row\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${P}row>)`, 'g'))) {
    const r = Number(attr(row[0], 'r'));
    const index = Number.isInteger(r) && r > 0 ? r - 1 : next;
    next = index + 1;
    const cells: string[] = [];
    const seen: string[] = [];
    const kinds: string[] = [];
    let col = 0;
    for (const c of all(row[2] ?? '', new RegExp(`<${P}c\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${P}c>)`, 'g'))) {
      if (++budget.cells > MAX_CELLS) throw new Error('xlsx_too_large');
      const tag = c[1];
      const inner = c[2] ?? '';
      const at = columnIndex(attr(tag, 'r')) ?? col;
      col = at + 1;
      const type = attr(tag, 't') ?? 'n';
      const v = new RegExp(`<${P}v\\b[^>]*>([\\s\\S]*?)</${P}v>`).exec(inner)?.[1];
      let value = '';
      let show: string | null = null;
      if (type === 'inlineStr') value = runs(new RegExp(`<${P}is\\b[^>]*>([\\s\\S]*?)</${P}is>`).exec(inner)?.[1] ?? '');
      else if (v === undefined) value = '';
      else if (type === 's') value = shared[Number(v)] ?? '';
      else if (type === 'b') value = v.trim() === '1' ? 'TRUE' : 'FALSE';
      else if (type === 'str' || type === 'e' || type === 'd') value = unescape(v);
      else {
        const f = formats[Number(attr(tag, 's') ?? 0)] ?? { kind: 'number', decimals: null };
        value = formatNumber(unescape(v), f.kind, date1904);
        show = formatNumber(unescape(v), f.kind, date1904, f.decimals);
        const formula = new RegExp(`<${P}f\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${P}f>)`).exec(inner);
        kinds[at] = formula ? 'f' : 'v';
        numbers = true;
        if (formula) {
          const si = attr(formula[0], 'si');
          const text = formula[2] ? unescape(formula[2]) : si !== undefined ? (formulas.get(si) ?? '') : '';
          if (si !== undefined && formula[2]) formulas.set(si, text);
          if (text.includes('!')) linked++;
        }
      }
      cells[at] = value;
      seen[at] = show ?? value;
    }
    rows[index] = Array.from(cells, (x) => x ?? '');
    shown[index] = Array.from(seen, (x) => x ?? '');
    entered[index] = Array.from(kinds, (x) => x ?? '');
  }
  const [kept, keptShown, keptEntered] = tidyWith(rows, shown, entered);
  return { rows: kept, shown: keptShown, ...(linked ? { linked } : {}), ...(numbers ? { entered: keptEntered } : {}) };
}

/** Drops empty rows and columns of a sparse grid; keeps the rest in place. */
export function tidy(rows: (string | undefined)[][]): string[][] {
  return tidyWith(rows, rows)[0];
}

/** tidy, applied to other grids of the same shape too: the rows and columns `rows` keeps. */
function tidyWith(rows: (string | undefined)[][], ...others: (string | undefined)[][][]): string[][][] {
  const grid = (g: (string | undefined)[][]) => Array.from(g, (r) => Array.from(r ?? [], (x) => x ?? ''));
  const a = grid(rows);
  const keep = a.flatMap((r, i) => (r.some((x) => x.trim() !== '') ? [i] : []));
  const width = Math.max(0, ...keep.map((i) => a[i].length));
  const used = Array.from({ length: width }, (_, c) => keep.some((i) => (a[i][c] ?? '').trim() !== ''));
  const cut = (g: string[][]) => keep.map((i) => used.flatMap((u, c) => (u ? [g[i]?.[c] ?? ''] : [])));
  return [cut(a), ...others.map((g) => cut(grid(g)))];
}

/** The table without the title lines above it: rows from the first one that reads as column names (at least two
 *  named cells, at least half as many as the widest row, none of them a bare number). */
export function fromHeader(rows: string[][]): string[][] {
  const filled = (r: string[]) => r.filter((x) => x.trim() !== '');
  const width = Math.max(0, ...rows.map((r) => filled(r).length));
  const names = (r: string[]) => {
    const f = filled(r);
    return f.length >= Math.max(2, Math.ceil(width / 2)) && f.every((x) => !/^[-+]?[\d,.]+%?$/.test(x.trim()));
  };
  const at = rows.findIndex(names);
  return at > 0 ? tidy(rows.slice(at)) : rows;
}

/** Every worksheet of an .xlsx file, in workbook order. Throws 'xlsx_unreadable' or 'xlsx_too_large'. */
export async function xlsxSheets(file: ArrayBuffer | Uint8Array): Promise<Sheet[]> {
  const buf = file instanceof Uint8Array ? file : new Uint8Array(file);
  const text = async (name: string) => {
    const b = await readEntry(buf, name);
    return b ? new TextDecoder().decode(b) : null;
  };
  const workbook = await text('xl/workbook.xml');
  const rels = await text('xl/_rels/workbook.xml.rels');
  if (!workbook || !rels) throw new Error('xlsx_unreadable');
  const date1904 = /<(?:[\w.-]+:)?workbookPr\b[^>]*\sdate1904="(?:1|true)"/.test(workbook);
  const targets = new Map(all(rels, /<(?:[\w.-]+:)?Relationship\b[^>]*>/g).map((m) => [attr(m[0], 'Id'), attr(m[0], 'Target')] as const));
  const sharedXml = await text('xl/sharedStrings.xml');
  const shared = sharedXml ? all(sharedXml, new RegExp(`<${P}si\\b[^>]*>([\\s\\S]*?)</${P}si>`, 'g')).map((m) => runs(m[1])) : [];
  const stylesXml = await text('xl/styles.xml');
  const formats = stylesXml ? styleFormats(stylesXml) : [];
  const budget = { cells: 0 };
  const sheets: Sheet[] = [];
  for (const m of all(workbook, new RegExp(`<${P}sheet\\b[^>]*>`, 'g'))) {
    const id = /\s[\w.-]+:id="([^"]*)"/.exec(m[0])?.[1];
    const target = id ? targets.get(id) : undefined;
    if (!target || !/worksheets\//.test(target)) continue;
    const path = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
    const xml = await text(path);
    if (xml === null) throw new Error('xlsx_unreadable');
    sheets.push({ name: unescape(attr(m[0], 'name') ?? ''), ...sheetRows(xml, shared, formats, date1904, budget) });
  }
  if (!sheets.length) throw new Error('xlsx_unreadable');
  return sheets;
}

/** RFC 4180 CSV text for rows of cells. */
export function toCsv(rows: string[][]): string {
  const field = (s: string) => (/[",\r\n]|^\s|\s$/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s);
  return rows.map((r) => r.map(field).join(',')).join('\n') + '\n';
}
