// Numbers that are not figures a reader would check: parts of dates and times, years and months used as labels,
// codes and IDs, and list numbering. The engine extracts some of them (for example a date in a table cell becomes
// three numbers); the site leaves them out of the marks, the counts and the re-check. Only numbers the rules left
// unresolved are dropped, so nothing the engine matched or found wrong is hidden. Display only: the engine result
// is unchanged. Plain module: site/scripts/noise-test.mjs imports it directly.
//
// Two more kinds come from tables written as reports: a stated exchange rate ("1 加元 = 4.9 人民币", "汇率 4.9"),
// which converts other numbers rather than being one to check, and numbers inside a note at the end of a row
// ("发票收入  282.85  1385.97  故意多写 10"). A rate stays available to the workbook check as a figure to convert with.
//
// A sheet of text (ids, titles, web addresses, long text) read as a report brings numbers that are no statistics: the
// digits of a web address, numbers inside a long text cell, and a row's number or id in its first cell.
//
// A fiscal or school year (2012-13, 2012/13, 2012-2013, FY25, FY2024/25) is a period like a date: not a figure to
// check, and left readable so the model can tell which column of a table a figure belongs to.
import { CLIPPED, isClipped } from './pdftext.ts';

export type Noise = 'date' | 'code' | 'list' | 'rate' | 'note' | 'text' | 'part';
/** Kinds that only leave a number out; the workbook check still hides them like any figure (a rate can then be used). */
export const HIDDEN: Noise[] = ['rate', 'note'];
type Span = { start: number; end: number; kind: Noise };

/** The spans the workbook check leaves readable for the model: dates, codes and list numbers, as JSON for book_next. */
export const readableSpans = (text: string) =>
  JSON.stringify(
    spansOf(text)
      .filter((s) => !HIDDEN.includes(s.kind))
      .map(({ start, end }) => ({ start, end })),
  );

const MONTHS =
  'Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?';

const PATTERNS: [RegExp, Noise][] = [
  // 2025-11-15, 2025/11/15, 2025.11.15, also with spaces around the separators; 2025-11 and 2025/11 without spaces
  [/(?<![\d,.])(?:19|20)\d{2}\s*([-/.])\s*(?:0?[1-9]|1[0-2])\s*\1\s*(?:0?[1-9]|[12]\d|3[01])(?![\d%])/g, 'date'],
  [/(?<![\d,.])(?:19|20)\d{2}[-/](?:0?[1-9]|1[0-2])(?![\d%.,/-])/g, 'date'],
  // 2025年11月15日, 2025 年, 11月15日, 11月, 15号
  [/(?:19|20)\d{2}\s*年(?:度)?(?:\s*(?:0?[1-9]|1[0-2])\s*月(?:份)?(?:\s*(?:0?[1-9]|[12]\d|3[01])\s*[日号])?)?/g, 'date'],
  [/(?<![\d,.])(?:0?[1-9]|1[0-2])\s*月(?:份)?(?:\s*(?:0?[1-9]|[12]\d|3[01])\s*[日号])?/g, 'date'],
  // 11/15/2025, 15.11.2025
  [/(?<![\d,.])\d{1,2}([/.])\d{1,2}\1(?:19|20)?\d{2}(?![\d%])/g, 'date'],
  // 10:30, 10:30:15
  [/(?<![\d.])\d{1,2}:\d{2}(?::\d{2})?(?![\d%])/g, 'date'],
  // November 15, 2025 · Nov 15 · 15 November 2025
  [new RegExp(`\\b(?:${MONTHS})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+(?:19|20)\\d{2})?\\b`, 'g'), 'date'],
  [new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTHS})\\.?(?:,?\\s+(?:19|20)\\d{2})?\\b`, 'g'), 'date'],
  [new RegExp(`\\b(?:${MONTHS})\\.?\\s+(?:19|20)\\d{2}\\b`, 'g'), 'date'],
  // Q3 2025, H1 2025, FY 2025
  [/\b(?:Q[1-4]|H[12]|FY)\s*(?:19|20)\d{2}\b/g, 'date'],
  // FY25, FY 2024/25, FY24-25
  [/\bFY\s*'?(?:19|20)?\d{2}(?:\s*[-–/]\s*(?:19|20)?\d{2})?\b/g, 'date'],
  // Order and phone style numbers: 114-1234567-1234567
  [/(?<![\d,.])\d{2,}(?:-\d{2,}){2,}(?![\d%])/g, 'code'],
  // List numbering at the start of a line: 1. 1、 (1) （一）; 第 3 条
  [/^[ \t>#*|-]*(?:[(（]\s*\d{1,3}\s*[)）]|\d{1,3}\s*[、.．)）](?!\d))/gm, 'list'],
  [/第\s*\d{1,3}\s*[条项章节部分页点款]/g, 'list'],
  // Footnote markers [23], and the number of a table or figure: 表1, 图 2, 附表3
  [/\[\d{1,3}\]/g, 'list'],
  [/(?:附表|表|图)\s*\d{1,3}(?![\d.])/g, 'list'],
  // 1 加元 = 4.9 人民币 · 1 USD = 7.12 CNY · 100 日元 = 4.8 元
  [/(?<![\d.,])(?:1|10|100|1000)\s*[^\d\s=＝:：,，;；。]{1,8}\s*[=＝]\s*\d+(?:\.\d+)?(?![\d%])(?:\s*[^\d\s=＝:：,，;；。、()（）]{1,6})?/g, 'rate'],
  // 汇率 4.9 · 汇率：7.12 · exchange rate 1.08
  [/(?:汇率|兑换率|折算率|exchange rate|fx rate)\s*(?:为|是|按|[:：=＝])?\s*\d+(?:\.\d+)?(?![\d%])(?:\s*[^\d\s=＝:：,，;；。、()（）]{1,6})?/gi, 'rate'],
  // https://example.org/a/123, www.example.org/2024/05
  [/(?:https?:\/\/|www\.)\S+/gi, 'code'],
];

/** A cell this long, in a row of a table, is text to read: the numbers in it are not statistics. */
const LONG_CELL = 120;

const CELL_NUMBER = /^[-+−(]?[$€£¥]?\s?[\d,]*\.?\d+%?\)?$/;
const CJK = /[一-鿿]/g;

/** A note at the end of a table row: a line of three or more cells, numbers between the first and the last, and a last
 *  cell of words. */
function notes(text: string): Span[] {
  const out: Span[] = [];
  let at = 0;
  for (const line of text.split('\n')) {
    const cells = line.split('\t');
    const last = cells[cells.length - 1];
    const words = (last.replace(/[\d.,%]/g, '').match(CJK)?.length ?? 0) >= 3 || /[A-Za-z]{2,}\s+[A-Za-z]{2,}/.test(last);
    if (cells.length >= 3 && words && /\d/.test(last) && cells.slice(1, -1).every((c) => CELL_NUMBER.test(c.trim())))
      out.push({ start: at + line.length - last.length, end: at + line.length, kind: 'note' });
    at += line.length + 1;
  }
  return out;
}

/** Cells of table rows (lines of two or more tab-separated cells) that hold no statistic: a long text cell, and a row's
 *  number or id in the first of three or more cells when the next one is words. */
function cells(text: string): Span[] {
  const out: Span[] = [];
  let at = 0;
  for (const line of text.split('\n')) {
    const parts = line.split('\t');
    if (parts.length >= 2) {
      let start = at;
      parts.forEach((c, i) => {
        const id = i === 0 && parts.length >= 3 && /^\s*\d+\s*$/.test(c) && /[^\d\s.,%-]/.test(parts[1]);
        if (c.length >= LONG_CELL || id) out.push({ start, end: start + c.length, kind: c.length >= LONG_CELL ? 'text' : 'list' });
        start += c.length + 1;
      });
    }
    at += line.length + 1;
  }
  return out;
}

const LABEL = /(?:#|No\.?|编号|单号|订单号|运单号|追踪号|ID|SKU|ASIN|FNSKU|UPC|EAN)\s*[:：]?\s*$/i;

let cache: { text: string; spans: Span[] } | null = null;

// 2012-13, 2012/13, 2012–2013: two years in a row (the second written in full or by its last two digits), so a range
// of amounts such as 2000-2500 is not taken for one.
const YEARS = /(?<![\d,.])((?:19|20)\d{2})\s*[-–/]\s*(\d{2}|(?:19|20)\d{2})(?![\d%.,])/g;
function years(text: string): Span[] {
  const out: Span[] = [];
  YEARS.lastIndex = 0;
  for (let m = YEARS.exec(text); m; m = YEARS.exec(text)) {
    const first = Number(m[1]);
    const next = m[2].length === 2 ? (first + 1) % 100 : first + 1;
    if (Number(m[2]) === next) out.push({ start: m.index, end: m.index + m[0].length, kind: 'date' });
  }
  return out;
}

/** Dates, times, codes and list numbers in the text. */
export function spansOf(text: string): Span[] {
  if (cache?.text === text) return cache.spans;
  const spans: Span[] = [];
  for (const [re, kind] of PATTERNS) {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      spans.push({ start: m.index, end: m.index + m[0].length, kind });
      if (m[0].length === 0) re.lastIndex++;
    }
  }
  spans.push(...years(text), ...notes(text), ...cells(text));
  cache = { text, spans };
  return spans;
}

/** Why the number at [start, end) of the report text is not a figure to check, or null when it is one. */
export function noiseOf(text: string, start: number, end: number): Noise | null {
  for (const s of spansOf(text)) if (s.start <= start && end <= s.end) return s.kind;
  // Part of a code that mixes letters and digits: B08XYZ1234, SKU-10293, FY2025
  let a = start;
  let b = end;
  while (a > 0 && /[A-Za-z0-9_-]/.test(text[a - 1])) a--;
  while (b < text.length && /[A-Za-z0-9_-]/.test(text[b])) b++;
  const token = text.slice(a, b);
  if ((a < start || b > end) && (token.match(/[A-Za-z]/g)?.length ?? 0) >= 2 && (token.match(/\d/g)?.length ?? 0) >= 3) return 'code';
  // A long bare digit run, or a number right after an ID label
  const lit = text.slice(start, end);
  if (/^\d{9,}$/.test(lit)) return 'code';
  if (LABEL.test(text.slice(Math.max(0, start - 12), start))) return 'code';
  // A piece of a number written with thousands separators: a report the rules read as English (long English product
  // names) gives "1,250件" as 1 and "完成4,705" as 705, since Chinese text touches the number. Not a figure.
  if (/\d,$/.test(text.slice(Math.max(0, start - 2), start)) || /^,\d{3}(?!\d)/.test(text.slice(end, end + 5))) return 'part';
  // Digits at the end of a line a printed web page cut off (pdftext.ts marks it): the rest of the number is not in the
  // file. A number whose unit word was reached ("1288亿") is whole.
  if (text.startsWith(CLIPPED, end) && /[\d.]$/.test(lit)) return 'part';
  // A year at the end of a line of such a page, its 年 lost ("占比与2020"), also where the line stops just short of
  // the edge and has no mark.
  if (/^(?:19|20)\d{2}$/.test(lit) && /^[ \t]*(?:\n|$)/.test(text.slice(end, end + 3)) && isClipped(text)) return 'part';
  return null;
}

type ClaimLike = { claim_id: string; location: { start: number; end: number } };
type FindingLike = { claim_id: string; verdict: string };

/** Ids of the unresolved claims that are not figures to check. */
export function noiseIds(text: string, result: { claims: ClaimLike[]; findings: FindingLike[] } | null | undefined): Set<string> {
  const out = new Set<string>();
  if (!result) return out;
  const verdict = new Map(result.findings.map((f) => [f.claim_id, f.verdict]));
  for (const c of result.claims) {
    if (verdict.get(c.claim_id) !== 'unresolved') continue;
    if (noiseOf(text, c.location.start, c.location.end)) out.add(c.claim_id);
  }
  return out;
}
