// Excel workbooks (.xlsx) as tables, read in the browser with no dependencies: each worksheet becomes rows of text
// the way Excel shows them when it saves a CSV (numbers without grouping, percentages with %, dates as
// YYYY-MM-DD, formula cells as their saved result). Plain module: site/scripts/import-test.mjs imports it directly.
import { readEntry } from './zip.ts';

export type Sheet = { name: string; rows: string[][] };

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

/** Number format kind for each cell style index (the s attribute). */
function styleKinds(xml: string): Kind[] {
  const custom = new Map<number, string>();
  for (const m of all(xml, new RegExp(`<${P}numFmt\\b[^>]*>`, 'g'))) {
    const id = Number(attr(m[0], 'numFmtId'));
    const code = attr(m[0], 'formatCode');
    if (Number.isFinite(id) && code !== undefined) custom.set(id, unescape(code));
  }
  const xfs = new RegExp(`<${P}cellXfs\\b[^>]*>([\\s\\S]*?)</${P}cellXfs>`).exec(xml)?.[1] ?? '';
  return all(xfs, new RegExp(`<${P}xf\\b[^>]*>`, 'g')).map((m) => {
    const id = Number(attr(m[0], 'numFmtId') ?? 0);
    return custom.has(id) ? kindOfCode(custom.get(id)!) : (BUILTIN[id] ?? 'number');
  });
}

/** Up to 15 significant digits, as Excel shows and saves numbers; no exponent for ordinary sizes. */
export function plain(n: number): string {
  const r = Number(n.toPrecision(15));
  return Object.is(r, -0) ? '0' : String(r);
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

export function formatNumber(v: string, kind: Kind, date1904: boolean): string {
  const n = Number(v);
  if (!Number.isFinite(n) || v.trim() === '') return v;
  if (kind === 'percent') return plain(n * 100) + '%';
  if (kind === 'date' || kind === 'time') return serialDate(n, date1904, kind);
  return plain(n);
}

function columnIndex(ref: string | undefined): number | null {
  const letters = ref ? /^([A-Z]+)/i.exec(ref)?.[1] : undefined;
  if (!letters) return null;
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function sheetRows(xml: string, shared: string[], kinds: Kind[], date1904: boolean, budget: { cells: number }): string[][] {
  const rows: string[][] = [];
  let next = 0;
  for (const row of all(xml, new RegExp(`<${P}row\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${P}row>)`, 'g'))) {
    const r = Number(attr(row[0], 'r'));
    const index = Number.isInteger(r) && r > 0 ? r - 1 : next;
    next = index + 1;
    const cells: string[] = [];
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
      if (type === 'inlineStr') value = runs(new RegExp(`<${P}is\\b[^>]*>([\\s\\S]*?)</${P}is>`).exec(inner)?.[1] ?? '');
      else if (v === undefined) value = '';
      else if (type === 's') value = shared[Number(v)] ?? '';
      else if (type === 'b') value = v.trim() === '1' ? 'TRUE' : 'FALSE';
      else if (type === 'str' || type === 'e' || type === 'd') value = unescape(v);
      else value = formatNumber(unescape(v), kinds[Number(attr(tag, 's') ?? 0)] ?? 'number', date1904);
      cells[at] = value;
    }
    rows[index] = Array.from(cells, (x) => x ?? '');
  }
  return tidy(rows);
}

/** Drops empty rows and columns of a sparse grid; keeps the rest in place. */
export function tidy(rows: (string | undefined)[][]): string[][] {
  const kept = Array.from(rows, (r) => Array.from(r ?? [], (x) => x ?? '')).filter((r) => r.some((x) => x.trim() !== ''));
  const width = Math.max(0, ...kept.map((r) => r.length));
  const used = Array.from({ length: width }, (_, i) => kept.some((r) => (r[i] ?? '').trim() !== ''));
  return kept.map((r) => used.flatMap((u, i) => (u ? [r[i] ?? ''] : [])));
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
  const kinds = stylesXml ? styleKinds(stylesXml) : [];
  const budget = { cells: 0 };
  const sheets: Sheet[] = [];
  for (const m of all(workbook, new RegExp(`<${P}sheet\\b[^>]*>`, 'g'))) {
    const id = /\s[\w.-]+:id="([^"]*)"/.exec(m[0])?.[1];
    const target = id ? targets.get(id) : undefined;
    if (!target || !/worksheets\//.test(target)) continue;
    const path = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
    const xml = await text(path);
    if (xml === null) throw new Error('xlsx_unreadable');
    sheets.push({ name: unescape(attr(m[0], 'name') ?? ''), rows: sheetRows(xml, shared, kinds, date1904, budget) });
  }
  if (!sheets.length) throw new Error('xlsx_unreadable');
  return sheets;
}

/** RFC 4180 CSV text for rows of cells. */
export function toCsv(rows: string[][]): string {
  const field = (s: string) => (/[",\r\n]|^\s|\s$/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s);
  return rows.map((r) => r.map(field).join(',')).join('\n') + '\n';
}
