// Shared parts of the workbook holdout evaluation (docs/holdout.md). A workbook is read by the site's own code, which
// picks the summary sheets and the numbers a full review checks, exactly as the page does; this file adds what the
// evaluation needs on top: the Excel address of every number, the label files, a seeded random source and the
// injected errors. The evaluation's workbooks and labels live outside the repository; only made-up data is in it.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const REPO = path.dirname(SITE);
const site = (p) => import(pathToFileURL(path.join(SITE, p)).href);
const { xlsxSheets } = await site('src/lib/xlsx.ts');
const { readEntry } = await site('src/lib/zip.ts');
const { defaultRoles, byRoles } = await site('src/lib/book.ts');
const { noiseIds } = await site('src/lib/noise.ts');
const { reviewOrder } = await site('src/lib/owntables.ts');
export const { BOOK_CAP, BOOK_BATCH } = await site('src/lib/book.ts');

/** The judgment code this evaluation is frozen at, and the version of the workbook check in it. */
export const FROZEN = 'c28012e';
export const FROZEN_BOOK_VERSION = 11;
/** Paths whose content must equal FROZEN when the evaluation runs: the engine, the site code that reads workbooks and
 *  picks the numbers, and these scripts. */
export const FROZEN_PATHS = ['reportcheck', 'site/engine-py', 'site/src/lib', 'site/src/agent.tsx', 'site/scripts/holdout'];

export const GOLD = ['一致', '不一致', '待确认'];
export const SOURCES = { real: '公开真实', injected: '注入', synth: '合成' };
export const TYPES = ['符号反转', '多写小额', '数位颠倒', '小数点移位', '漏乘汇率'];

// ---- the engine, as the page loads it
let rcweb = null;
export async function engine() {
  if (rcweb) return rcweb;
  const { loadPyodide } = await site('node_modules/pyodide/pyodide.mjs');
  const dir = path.join(SITE, 'public/engine');
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const py = await loadPyodide();
  py.FS.mkdirTree('/rc/reportcheck');
  for (const f of Object.keys(manifest.files)) py.FS.writeFile('/rc/' + f, fs.readFileSync(path.join(dir, f)));
  py.runPython("import sys; sys.path.insert(0, '/rc')");
  rcweb = py.pyimport('rcweb');
  return rcweb;
}
export const enc = (s) => new TextEncoder().encode(s);

// ---- Excel addresses of the cells xlsxSheets keeps
const P = '(?:[\\w.-]+:)?';
const attr = (tag, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
const all = (text, re) => Array.from(text.matchAll(re));
export const columnName = (i) => {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};
const columnIndex = (ref) => {
  const m = /^([A-Z]+)\d/.exec(ref ?? '');
  return m ? [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : null;
};
const runs = (xml) =>
  all(xml.replace(new RegExp(`<${P}rPh\\b[\\s\\S]*?</${P}rPh>`, 'g'), ''), new RegExp(`<${P}t\\b[^>]*?(?:/>|>([\\s\\S]*?)</${P}t>)`, 'g'))
    .map((m) => m[1] ?? '')
    .join('');

/** For each sheet, the Excel address of every cell of its rows as xlsxSheets returns them (empty rows and columns are
 *  dropped there), or null when the two readings do not line up; addressOf then falls back to row and column numbers. */
async function addressesOf(bytes, sheets) {
  const text = async (name) => {
    const b = await readEntry(bytes, name);
    return b ? new TextDecoder().decode(b) : null;
  };
  const workbook = await text('xl/workbook.xml');
  const rels = await text('xl/_rels/workbook.xml.rels');
  const targets = new Map(all(rels, /<(?:[\w.-]+:)?Relationship\b[^>]*>/g).map((m) => [attr(m[0], 'Id'), attr(m[0], 'Target')]));
  const sharedXml = await text('xl/sharedStrings.xml');
  const shared = sharedXml ? all(sharedXml, new RegExp(`<${P}si\\b[^>]*>([\\s\\S]*?)</${P}si>`, 'g')).map((m) => runs(m[1])) : [];
  const out = [];
  for (const m of all(workbook, new RegExp(`<${P}sheet\\b[^>]*>`, 'g'))) {
    const id = /\s[\w.-]+:id="([^"]*)"/.exec(m[0])?.[1];
    const target = id ? targets.get(id) : undefined;
    if (!target || !/worksheets\//.test(target)) continue;
    const xml = await text(target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, ''));
    const filled = []; // filled[row] = set of columns with a value
    let next = 0;
    for (const row of all(xml, new RegExp(`<${P}row\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${P}row>)`, 'g'))) {
      const r = Number(attr(row[0], 'r'));
      const index = Number.isInteger(r) && r > 0 ? r - 1 : next;
      next = index + 1;
      let col = 0;
      for (const c of all(row[2] ?? '', new RegExp(`<${P}c\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${P}c>)`, 'g'))) {
        const at = columnIndex(attr(c[1], 'r')) ?? col;
        col = at + 1;
        const type = attr(c[1], 't') ?? 'n';
        const inner = c[2] ?? '';
        const v = new RegExp(`<${P}v\\b[^>]*>([\\s\\S]*?)</${P}v>`).exec(inner)?.[1];
        const value =
          type === 'inlineStr'
            ? runs(new RegExp(`<${P}is\\b[^>]*>([\\s\\S]*?)</${P}is>`).exec(inner)?.[1] ?? '')
            : v === undefined
              ? ''
              : type === 's'
                ? (shared[Number(v)] ?? '')
                : v;
        if (value.trim() !== '') (filled[index] ??= new Set()).add(at);
      }
    }
    const keep = filled.flatMap((s, i) => (s?.size ? [i] : []));
    const width = Math.max(0, ...keep.flatMap((i) => [...filled[i]].map((c) => c + 1)));
    const used = Array.from({ length: width }, (_, c) => keep.some((i) => filled[i].has(c))).flatMap((u, c) => (u ? [c] : []));
    out.push(keep.map((i) => used.map((c) => columnName(c) + (i + 1))));
  }
  return sheets.map((s, k) => {
    const refs = out[k];
    const lines = refs && refs.length === s.rows.length && refs.every((r, i) => r.length >= s.rows[i].length);
    return lines ? refs : null;
  });
}
const addressOf = (refs, row, col) => refs?.[row]?.[col] ?? `第${row + 1}行第${col + 1}列`;

/** The report text byRoles makes from the summary sheets, with the span and address of every filled cell. */
function layout(sheets, refs, summaries) {
  let text = '';
  const cells = [];
  summaries.forEach((i, k) => {
    if (k) text += '\n';
    if (summaries.length > 1) text += `【${sheets[i].name}】\n\n`;
    let first = true;
    (sheets[i].shown ?? sheets[i].rows).forEach((r, y) => {
      const cols = r.flatMap((x, c) => (x.trim() !== '' ? [c] : []));
      if (!cols.length) return;
      if (!first) text += '\n\n';
      first = false;
      cols.forEach((c, j) => {
        if (j) text += '\t';
        const t = r[c].trim().replace(/\s*\n\s*/g, ' ');
        cells.push({ sheet: sheets[i].name, row: y, col: c, text: t, address: addressOf(refs[i], y, c), start: text.length, end: text.length + t.length });
        text += t;
      });
    });
    text += '\n';
  });
  return { text, cells };
}

/**
 * A workbook the way the page reads it in a full review, with no model: the roles the program gives its sheets, the
 * report text of its summary sheets, the data tables, and the numbers. `numbers` lists every number of the summary
 * sheets that is not a date, code, list number, rate or note, in report order, each with its address and whether the
 * rules left it out of the check (`blocked`, shown on the page as not in the range the program checks).
 * `injections` are applied to the cells first (the injected copies of a workbook).
 */
export async function readWorkbook(bytes, name, injections = []) {
  const sheets = await xlsxSheets(bytes);
  const refs = await addressesOf(bytes, sheets);
  for (const x of injections) inject(sheets, refs, x);
  const roles = defaultRoles(sheets);
  const book = byRoles(sheets, roles);
  const out = { name, sheets: sheets.map((s, i) => ({ name: s.name, role: roles[i] })), text: book.text, tables: book.tables, numbers: [], result: null };
  if (!book.summaries.length) return out;
  const { text, cells } = layout(sheets, refs, book.summaries);
  if (text !== book.text) throw new Error(`${name}: 汇总表文字和网站读出的不一样`);
  const result = JSON.parse((await engine()).book_start(enc(text)));
  if (result.error) throw new Error(`${name}: ${result.error}`);
  const noise = noiseIds(text, result);
  const seen = new Map();
  for (const c of [...result.claims].sort((a, b) => a.location.start - b.location.start)) {
    const cell = cells.find((x) => x.start <= c.location.start && c.location.end <= x.end);
    if (!cell) throw new Error(`${name}: 找不到数字所在的单元格`);
    const n = (seen.get(cell) ?? 0) + 1;
    seen.set(cell, n);
    if (noise.has(c.claim_id)) continue;
    const address = n > 1 ? `${cell.address}#${n}` : cell.address;
    out.numbers.push({ id: c.claim_id, literal: c.literal, sheet: cell.sheet, address, key: keyOf(name, cell.sheet, address), blocked: !!c.parse_reason, row: cell.row, col: cell.col, cell: cell.text });
  }
  out.result = result;
  out.lines = text.split('\n');
  return out;
}
export const keyOf = (workbook, sheet, address) => `${workbook}|${sheet}|${address}`;

/** The numbers a full review checks, as the page takes them (site/src/lib/owntables.ts reviewOrder): the summary's
 *  key numbers first, then the rest in report order, the first BOOK_CAP. Claim ids of book.result. */
export const reviewIds = (book, keyIds) =>
  reviewOrder({ report: book.text, result: book.result, summary: { key: keyIds.map((id) => ({ id })) } }).slice(0, BOOK_CAP);

// ---- the list of numbers to label and check (the pick step, docs/holdout.md)
export const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

/** The list the pick step fixed, checked against the workbooks now in real: the entry of each workbook by name, and
 *  what does not match (no list, a workbook added, removed or changed since). */
export function readPicked(dir, files) {
  const p = paths(dir);
  if (!fs.existsSync(p.picked)) return { picked: null, problems: ['没有 picked.json，先运行定名单脚本'] };
  const list = JSON.parse(fs.readFileSync(p.picked, 'utf8'));
  const picked = new Map(list.workbooks.map((w) => [w.workbook, w]));
  const problems = [];
  for (const f of files) {
    const w = picked.get(f);
    if (!w) problems.push(`${f} 不在名单里（定名单之后才放进 real？），请重新定名单`);
    else if (w.sha256 !== sha256(fs.readFileSync(path.join(p.real, f)))) problems.push(`${f} 在定名单之后改过，请重新定名单`);
  }
  for (const w of picked.keys()) if (!files.includes(w)) problems.push(`名单里的 ${w} 不在 real 里了，请重新定名单`);
  return { picked, problems };
}

/** The numbers of a workbook that are on its list, in the list's order; null when one of them is not among the
 *  workbook's numbers any more. */
export function onList(book, entry) {
  const byKey = new Map(book.numbers.map((n) => [n.key, n]));
  const out = entry.numbers.map((x) => byKey.get(keyOf(book.name, x.sheet, x.address)));
  return out.every(Boolean) ? out : null;
}

// ---- injected errors
function inject(sheets, refs, x) {
  const s = sheets.findIndex((t) => t.name === x.sheet);
  const grid = sheets[s]?.shown ?? sheets[s]?.rows;
  const at = grid?.flatMap((r, y) => r.flatMap((_, c) => (addressOf(refs[s], y, c) === x.address.split('#')[0] ? [[y, c]] : [])))[0];
  if (!at || grid[at[0]][at[1]].trim() !== x.from) throw new Error(`${x.workbook}: 注入的单元格和记录不符，文件可能换过`);
  const [y, c] = at;
  if (sheets[s].shown) sheets[s].shown[y][c] = x.to;
  sheets[s].rows[y][c] = x.to.replace(/,/g, '');
}

const PLAIN = /^(-?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?$/;
/** A number written as a plain cell: sign, digits, decimals and whether it groups thousands. Null for anything else. */
export function parseNumber(literal) {
  const m = PLAIN.exec(literal.trim());
  if (!m) return null;
  const int = m[2].replace(/,/g, '');
  const dec = m[3] ?? '';
  return { neg: m[1] === '-', units: BigInt(int + dec), dec: dec.length, grouped: m[2].includes(',') };
}
export function formatNumber({ neg, units, dec, grouped }) {
  let digits = units.toString().padStart(dec + 1, '0');
  let int = digits.slice(0, digits.length - dec);
  const frac = digits.slice(digits.length - dec);
  if (grouped) int = int.replace(/\B(?=(\d{3})+$)/g, ',');
  return (neg && units !== 0n ? '-' : '') + int + (dec ? '.' + frac : '');
}
const roundUnits = (units, from, to) => {
  if (to >= from) return units * 10n ** BigInt(to - from);
  const d = 10n ** BigInt(from - to);
  return (units + d / 2n) / d;
};
export const valueOf = (n) => Number(n.units) / 10 ** n.dec * (n.neg ? -1 : 1);

/** One injected error of the given type in a plain number, or null when the type does not apply to it. `other` is the
 *  number a converted cell was converted from (for 漏乘汇率). */
export function mutate(literal, type, rng, other = null) {
  const n = parseNumber(literal);
  if (!n) return null;
  const out = (() => {
    if (type === '符号反转') return n.units === 0n ? null : { ...n, neg: !n.neg };
    if (type === '多写小额') {
      // 0.5% to 5% of the number, to one significant figure, and at least ten of its last place
      const size = Math.abs(valueOf(n)) * (0.005 + rng() * 0.045);
      const one = 10 ** Math.floor(Math.log10(size || 1));
      const extra = BigInt(Math.max(10, Math.round(Math.max(1, Math.round(size / one)) * one * 10 ** n.dec)));
      return { ...n, units: n.units + extra };
    }
    if (type === '数位颠倒') {
      const d = n.units.toString().padStart(n.dec + 1, '0').split('');
      const places = d.flatMap((x, i) => (i + 1 < d.length && x !== d[i + 1] && !(i === 0 && d[1] === '0') ? [i] : []));
      if (!places.length) return null;
      const i = places[Math.floor(rng() * places.length)];
      [d[i], d[i + 1]] = [d[i + 1], d[i]];
      return { ...n, units: BigInt(d.join('')) };
    }
    if (type === '小数点移位') {
      const up = n.dec === 0 || rng() < 0.5;
      const units = up ? n.units * 10n : roundUnits(n.units, n.dec + 1, n.dec);
      return units === 0n ? null : { ...n, units };
    }
    if (type === '漏乘汇率') {
      const o = other && parseNumber(other);
      return o ? { ...n, neg: o.neg, units: roundUnits(o.units, o.dec, n.dec) } : null;
    }
    return null;
  })();
  if (!out) return null;
  const text = formatNumber(out);
  return text === literal.trim() ? null : text;
}

/** The stated rates of a report text: "1 加元 = 4.9 人民币" gives 4.9, "汇率 7.12" gives 7.12. */
export function ratesOf(text) {
  const rates = [];
  for (const m of text.matchAll(/(?<![\d.,])(1|10|100|1000)\s*[^\d\s=＝:：,，;；。]{1,8}\s*[=＝]\s*(\d+(?:\.\d+)?)/g)) rates.push(Number(m[2]) / Number(m[1]));
  // "汇率：1 加元 = 4.9" is the first form: the 1 there is not a rate.
  for (const m of text.matchAll(/(?:汇率|兑换率|折算率|exchange rate|fx rate)\s*(?:为|是|按|[:：=＝])?\s*(\d+(?:\.\d+)?)(?![\d%.])(?!\s*[^\d\s=＝:：,，;；。]{1,8}\s*[=＝])/gi)) rates.push(Number(m[1]));
  return [...new Set(rates)];
}

/** Numbers of the list that are another number of their row converted at a stated rate: [converted, from]. */
export function convertedPairs(book) {
  const rates = ratesOf(book.text);
  const pairs = [];
  for (const b of book.numbers) {
    const nb = parseNumber(b.literal);
    if (!nb || b.blocked) continue;
    for (const a of book.numbers) {
      const na = parseNumber(a.literal);
      if (!na || a === b || a.sheet !== b.sheet || a.row !== b.row || a.col >= b.col) continue;
      const half = (n) => 0.5 * 10 ** -n.dec;
      if (rates.some((r) => Math.abs(valueOf(nb) - valueOf(na) * r) <= half(nb) + half(na) * r + 1e-9 && valueOf(na) !== 0)) pairs.push([b, a]);
    }
  }
  return pairs;
}

// ---- seeded random numbers
export function seeded(seed) {
  const h = crypto.createHash('sha256').update(String(seed)).digest();
  let a = h.readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const pick = (rng, list) => list[Math.floor(rng() * list.length)];
export function shuffle(rng, list) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// ---- files
export const paths = (dir) => ({
  real: path.join(dir, 'real'),
  labels: path.join(dir, 'labels.csv'),
  picked: path.join(dir, 'picked.json'),
  injected: path.join(dir, 'injected.json'),
  synth: path.join(dir, 'synth'),
  synthLabels: path.join(dir, 'synth-labels.csv'),
  runs: path.join(dir, 'runs'),
});
export const workbooksIn = (folder) =>
  fs.existsSync(folder) ? fs.readdirSync(folder).filter((f) => /\.xlsx$/i.test(f) && !f.startsWith('~$')).sort() : [];
export const others = (folder) =>
  fs.existsSync(folder) ? fs.readdirSync(folder).filter((f) => !/\.xlsx$/i.test(f) && !f.startsWith('~$') && !f.startsWith('.')).sort() : [];

export const COLUMNS = ['工作簿', '表', '单元格', '数值', '金标', '备注'];
const quote = (s) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
/** A label file: UTF-8 with a byte order mark, so Excel opens it with the Chinese intact. */
export function writeCsv(file, header, rows) {
  const text = [header, ...rows].map((r) => r.map((x) => quote(String(x ?? ''))).join(',')).join('\r\n') + '\r\n';
  fs.writeFileSync(file, '﻿' + text);
}
/** The text of a label file as Excel may save it: UTF-8, or GBK when saved as plain "CSV" on a Chinese system. */
export function decodeCsv(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('gbk').decode(bytes);
  }
}
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') cell += text[i++];
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') row.push(cell), (cell = '');
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell), rows.push(row), (row = []), (cell = '');
    } else cell += ch;
  }
  if (cell || row.length) row.push(cell), rows.push(row);
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}
/** Rows of a label file as objects by column name. */
export function readCsv(file) {
  const [header = [], ...rows] = parseCsv(decodeCsv(fs.readFileSync(file)));
  const names = header.map((h) => h.trim());
  return rows.map((r) => Object.fromEntries(names.map((h, i) => [h, (r[i] ?? '').trim()])));
}
