// A report with no data is checked against itself: the tables written in it (rows of tab-separated cells, as the
// Word and PDF readers write them) are its data, and its other numbers form one more table, by their ids, so a number
// can be checked against the others: parts against their total, a share, the same item written twice. Numbers inside
// the report's tables are data, not numbers to check. Plain module: site/scripts/regression-test.mjs imports it.
import type { BookTable } from '../types';
import { tablesOf } from './book.ts';
import { noiseIds } from './noise.ts';

export type Span = { start: number; end: number };

/** The name of the table of the report's own numbers. */
export const OWN = '报告里的数';

const TITLE = /^表\s*\d|^Table\s+\d/i;
const NUMBER = /^[-+−]?[\d,]*\.?\d+%?$/;
/** Short lines above a table may be its header, with merged header cells wrapped onto lines of their own. */
const HEADER_LINE = 30;

/** Tables written inside a report: runs of two or more lines of tab-separated cells that hold numbers, read like a
 *  sheet. When the run starts with numbers, its header is above it: the short lines up to the title, their cells
 *  joined (a PDF wraps a merged header cell onto a line of its own). Named by the title line ("表1 主要农产品产量").
 *  Also where those lines are in the text. */
export function reportTables(text: string): { tables: BookTable[]; spans: Span[] } {
  const lines: { text: string; start: number; end: number }[] = [];
  let at = 0;
  for (const part of text.split('\n')) {
    if (part.trim()) lines.push({ text: part, start: at, end: at + part.length });
    at += part.length + 1;
  }
  const cells = (l: { text: string }) => l.text.split('\t').map((c) => c.trim());
  const tables: BookTable[] = [];
  const spans: Span[] = [];
  const names = new Set<string>();
  for (let i = 0; i < lines.length; ) {
    if (!lines[i].text.includes('\t')) {
      i++;
      continue;
    }
    let j = i;
    while (j < lines.length && lines[j].text.includes('\t')) j++;
    // A title line ("表1\t…") is not a row. Rows of a table hold numbers in cells of their own; a page header, a menu
    // bar or a wrapped sentence does not, and such lines at the end of a run are left out of it.
    const counts = (l: { text: string }) => cells(l).slice(1).some((c) => NUMBER.test(c));
    let first = i;
    while (first < j && TITLE.test(lines[first].text)) first++;
    let end = j;
    while (end > first && !counts(lines[end - 1])) end--;
    const run = lines.slice(first, end);
    if (run.filter(counts).length >= 2) {
      const width = Math.max(...run.filter(counts).map((l) => cells(l).length));
      let header: string[] | null = null;
      let k = first;
      if (/\d/.test(run[0].text)) {
        // The header above: the short lines back to the title. A PDF can cut off the right-hand columns, so when
        // the header has more cells than the rows, the leftmost are theirs.
        const above: string[] = [];
        let back = k;
        while (back > 0 && first - back < 8 && !TITLE.test(lines[back - 1].text) && lines[back - 1].text.length <= HEADER_LINE * Math.max(1, cells(lines[back - 1]).length)) {
          above.unshift(...cells(lines[back - 1]));
          back--;
        }
        if (above.length >= width) {
          header = above.slice(0, width);
          k = back;
        }
      }
      const title = k > 0 && (TITLE.test(lines[k - 1].text) || lines[k - 1].text.length <= 40) ? lines[k - 1].text.replace(/^#+\s*/, '').replace(/\t/g, ' ').trim() : '';
      let name = title || `报告中的表 ${tables.length + 1}`;
      while (names.has(name) || name === OWN) name += ' (2)';
      // A line or two with a wide gap (a page header, a wrapped sentence) is not a table: it needs two rows.
      const found = tablesOf({ name, rows: [...(header ? [header] : []), ...run.map(cells)] }).filter((t) => t.rows.length >= 2);
      if (found.length) {
        found.forEach((t) => names.add(t.name));
        tables.push(...found);
        spans.push({ start: lines[k].start, end: run[run.length - 1].end });
      }
    }
    i = j;
  }
  return { tables, spans };
}

type ClaimLike = { claim_id: string; literal: string; location: { start: number; end: number }; parse_reason?: string | null };

/** The report's own numbers as a table, by id: every number that is not inside one of its tables, not a date, code
 *  or list number (`noise`), and not one the rules leave out. */
export function ownTable(claims: ClaimLike[], noise: Set<string>, spans: Span[]): BookTable {
  const inTable = (c: ClaimLike) => spans.some((s) => s.start <= c.location.start && c.location.end <= s.end);
  return {
    name: OWN,
    headers: ['编号', '数值'],
    rows: claims.filter((c) => !noise.has(c.claim_id) && !c.parse_reason && !inTable(c)).map((c) => [c.claim_id, c.literal]),
    own: true,
  };
}

// A rate or a change compared with last year: the words right before it in its clause.
const COMPARED = /(?:比上年末?|比去年|同比|环比|比上月|比上季|较上年|与上年相比)[^，。；]{0,10}$|(?:增长|下降|提高|降低|减少|增加|上升|上涨|下跌|回落|扩大|收窄|缩小|增产|减产|增速|涨幅|降幅)[了为约达]?$/;

// An amount of change written right after its verb: 增加 400.0 万个, 减少 100.0 万人.
const CHANGED_BY = /(?:增加|减少|增长|下降|多|少)了?\s*$/;

/** Whether a rate follows a level and the change in it, in the same sentence ("门店2400.0万个，比2018年末增加400.0万个，
 *  增长20.0%"): the earlier level is the level less the change, so the rate needs nothing from outside. */
function hasLevelAndChange(text: string, claims: ClaimLike[], rate: ClaimLike): boolean {
  // A line a printed page cut off goes on after the cut; a PDF may set the next line apart as a paragraph.
  const flat = text.slice(0, rate.location.start).replace(/⟨…⟩\s+/g, (m) => m.replace(/\n/g, ' '));
  const from = Math.max(0, ...[...flat.matchAll(/[。；;\n]/g)].map((m) => (m.index ?? 0) + 1));
  const before = claims
    .filter((c) => c.location.start >= from && c.location.end <= rate.location.start && !/%|％/.test(c.literal))
    .sort((a, b) => a.location.start - b.location.start);
  const change = before[before.length - 1];
  return before.length >= 2 && CHANGED_BY.test(text.slice(Math.max(from, change.location.start - 8), change.location.start));
}

// The verbs of a comparison, to read one whose first characters a printed page cut off ("提" of 提高 lost: "高").
const VERBS = ['增长', '下降', '提高', '降低', '减少', '增加', '上升', '上涨', '下跌', '回落', '扩大', '收窄', '缩小'];

/** Numbers of a report that compare with last year (比上年增长 5.0%, 提高 0.4 个百分点): a report on its own cannot give
 *  last year's value, so they need outside data and are not asked about. Rates and percentage points only; a rate that
 *  follows the level and the change it is worked out from is asked about. A line a printed page cut off may have lost
 *  the start of the verb ("高3.6个百分点" after a cut) or the end of 百分点 ("0.7个百分⟨…⟩"). */
export function comparedIds(text: string, claims: ClaimLike[]): Set<string> {
  const out = new Set<string>();
  for (const c of claims) {
    const rate = /%|％/.test(c.literal);
    const after = text.slice(c.location.end, c.location.end + 8);
    if (!rate && !/百分点/.test(c.literal) && !/^\s*个?百分点/.test(after) && !/^\s*个?百分?⟨…⟩/.test(after)) continue;
    const clause = text.slice(Math.max(0, c.location.start - 30), c.location.start).split(/[，。；：,;\n\t]/).pop() ?? '';
    const words = clause.replace(/\s+/g, '').replace(/\[\d{1,3}\]$/, '');
    const line = text.lastIndexOf('\n', c.location.start - 1) + 1;
    const cut = words && clause.length === c.location.start - line && /⟨…⟩\s*$/.test(text.slice(0, line));
    if (!COMPARED.test(words) && !(cut && VERBS.some((v) => v.length > words.length && v.endsWith(words)))) continue;
    if (rate && hasLevelAndChange(text, claims, c)) continue;
    out.add(c.claim_id);
  }
  return out;
}

/** Ids of the numbers inside the report's tables: the data of a report checked against itself, not checked. */
export const tableIds = (claims: ClaimLike[], spans: Span[]) =>
  new Set(claims.filter((c) => spans.some((s) => s.start <= c.location.start && c.location.end <= s.end)).map((c) => c.claim_id));

/** The numbers of a check that are not checked or listed: dates, codes and the like, and in a report checked against
 *  itself, the numbers inside its own tables. */
export function quietIds(check: {
  report: string;
  result: { claims: ClaimLike[]; findings: { claim_id: string; verdict: string }[] };
  own?: { spans: Span[] };
}): Set<string> {
  const out = noiseIds(check.report, check.result);
  if (check.own) for (const id of tableIds(check.result.claims, check.own.spans)) out.add(id);
  return out;
}

type FindingOf = { claim_id: string; verdict: string; reason_code: string; book?: { missing?: string } | null; [k: string]: unknown };

/** A report checked against itself, at its start: numbers compared with last year marked as needing outside data
 *  (never asked about), and the table of its other numbers. Used when a check is made and when a saved one is made
 *  new for a later version, so both count the same way. */
export function ownStart<R extends { claims: ClaimLike[]; findings: FindingOf[] }>(text: string, result: R, spans: Span[]): { result: R; table: BookTable } {
  const noise = noiseIds(text, result);
  const last = comparedIds(text, result.claims.filter((c) => !noise.has(c.claim_id)));
  return {
    result: {
      ...result,
      findings: result.findings.map((f) =>
        last.has(f.claim_id)
          ? { ...f, verdict: 'unresolved', reason_code: 'book_external', steps: [], warnings: [], book: { missing: 'compared_with_last_year', places: [] } }
          : f,
      ),
    },
    table: ownTable(result.claims, noise, spans),
  };
}

const CUT = '⟨…⟩';
/** A figure the cut took the end of, or all of after its first digits ("总计1⟨…⟩", "5120亿⟨…⟩"). */
const LOST_FIGURE = /\d[\d.]*[万亿千百十个人元%‰]{0,2}$/;
/** The start of a clause that relates to the number before it. */
const RELATES = /^\s*(?:其中|比|较|同比|增|减|下降|提高|降低|上升|占|合计|共)/;

/** Whether the numbers that would check this one may be in a line a printed page cut off: its own clause runs
 *  across a cut (its words or its level lost), a figure of its sentence was cut, or a 其中 clause after it (its parts)
 *  was. The sentence goes on across a cut line, which the PDF reader ends with a paragraph break of its own. */
export function nearCut(text: string, start: number, end: number): boolean {
  if (!text.includes(CUT)) return false;
  const real = (at: number) => text.startsWith('\n\n', at) && !text.endsWith(CUT, at);
  let a = start;
  while (a > 0 && text[a - 1] !== '。' && !real(a - 2)) a--;
  let b = end;
  while (b < text.length && text[b] !== '。' && !real(b)) b++;
  const sentence = text.slice(a, b);
  const at = start - a;
  const stops = /[，,；;：:]/g;
  const bounds = [0, ...[...sentence.matchAll(stops)].map((m) => m.index! + 1), sentence.length + 1];
  const clauseOf = (k: number) => {
    const i = bounds.findIndex((x) => x > k);
    return sentence.slice(bounds[i - 1], bounds[i] - 1);
  };
  if (clauseOf(at).includes(CUT)) return true;
  for (let k = sentence.indexOf(CUT); k >= 0; k = sentence.indexOf(CUT, k + 1)) {
    if (LOST_FIGURE.test(sentence.slice(0, k))) return true;
    // The part of the sentence the cut is in, from the last semicolon: "；其中，东⟨…⟩".
    const part = sentence.slice(Math.max(sentence.lastIndexOf('；', k), sentence.lastIndexOf(';', k)) + 1, k);
    if (k > at && /^\s*其中/.test(part)) return true;
    // A clause after it that relates to it was cut: its change ("比2018年末⟨…⟩"), its share or its parts.
    if (k > at && RELATES.test(clauseOf(k))) return true;
  }
  return false;
}

/** How a number of a report checked against itself that cannot be settled from it is shown, decided by the program:
 *  compared with last year (set aside, needs last year's data); its checking numbers lost where a printed page cut a
 *  line; or a figure the report gives with nothing in it to work the figure out from. Undefined for any other. */
export function outsideKind(
  text: string,
  claim: { location: Span },
  finding: { verdict: string; reason_code?: string | null; book?: { missing?: string } | null },
): 'lastyear' | 'cut' | 'raw' | undefined {
  if (finding.verdict !== 'unresolved' || (finding.reason_code !== 'book_external' && finding.reason_code !== 'book_per_capita')) return undefined;
  if (finding.book?.missing === 'compared_with_last_year') return 'lastyear';
  return nearCut(text, claim.location.start, claim.location.end) ? 'cut' : 'raw';
}

/** Words of a reason that name data a workbook does not hold: last year's, or a rate between currencies. */
const OUTSIDE_DATA = /上年|去年|上期|同期|同比|环比|汇率|last year|previous year|prior year|exchange rate/i;

/** A workbook check: a number the workbook gives no way to work out, which the program read as typed into its cell
 *  with no formula (check.typed, from the file's cells), is a figure of the workbook itself: shown as 原始数据, to be
 *  checked against its own source, not as needing data from outside. A rate or percentage points is worked out from
 *  something by nature, and a reason that names last year's data or an exchange rate does need data from outside:
 *  those stay as they are. Undefined for any other number, and for a file read without its formulas. */
export function enteredKind(
  check: { typed?: [number, number][] },
  claim: { literal: string; location: Span },
  finding: { verdict: string; reason_code?: string | null; book?: { missing?: string } | null },
): 'raw' | undefined {
  if (finding.verdict !== 'unresolved' || finding.reason_code !== 'book_external') return undefined;
  const missing = finding.book?.missing ?? '';
  if (missing === 'compared_with_last_year' || missing === 'needs_two_rates' || OUTSIDE_DATA.test(missing)) return undefined;
  if (/%|％|‰|百分点|percentage point/i.test(claim.literal)) return undefined;
  return check.typed?.some(([a, b]) => a <= claim.location.start && claim.location.end <= b) ? 'raw' : undefined;
}

/** The other words of the row a number stands in (a note, a source), as the workbook writes them: the cells of its line
 *  in the report's text that are not numbers, at most 160 characters. */
export function rowWords(text: string, at: number): string {
  const start = text.lastIndexOf('\n', at - 1) + 1;
  const end = text.indexOf('\n', at);
  const cells = text
    .slice(start, end < 0 ? text.length : end)
    .split('\t')
    .map((x) => x.trim())
    .filter((x) => x && !/^[-+−]?[\d,.]+%?$/.test(x));
  const words = cells.join('；');
  return words.length > 160 ? words.slice(0, 159) + '…' : words;
}

/** A report checked against itself, counted over all of its own numbers (not its tables' cells, dates or codes, or
 *  the few the rules leave out): how many compare with last year, how many were checked, how many of those are
 *  figures with nothing to work them out from (raw) and how many lost their checking numbers at a cut line (cut),
 *  how many wait, and how many requests could not reach. */
export function ownCounts(check: { report: string; result: { claims: ClaimLike[]; findings: FindingOf[] }; own?: { spans: Span[] } }) {
  const quiet = quietIds(check);
  const byId = new Map(check.result.findings.map((f) => [f.claim_id, f]));
  const base = check.result.claims.filter((c) => !quiet.has(c.claim_id) && !c.parse_reason);
  const kinds = base.map((c) => (byId.get(c.claim_id) ? outsideKind(check.report, c, byId.get(c.claim_id)!) : undefined));
  const n = (test: (f: FindingOf) => boolean) => base.filter((c) => byId.get(c.claim_id) && test(byId.get(c.claim_id)!)).length;
  const lastYear = kinds.filter((k) => k === 'lastyear').length;
  const raw = kinds.filter((k) => k === 'raw').length;
  const cut = kinds.filter((k) => k === 'cut').length;
  const waiting = n((f) => f.reason_code === 'book_pending');
  const quota = n((f) => f.reason_code === 'book_quota');
  return { total: base.length, lastYear, outside: raw + cut, raw, cut, waiting, quota, checked: base.length - lastYear - waiting - quota };
}

/** The numbers a review takes, in order; the first BOOK_CAP get a place. The summary's key numbers come first, since
 *  the page shows them; then the rest in the order of the report, or, in a report checked against itself, those with
 *  another number in their paragraph first. Dates, codes and the like take no place; nor, in a report checked against
 *  itself, the numbers of its tables, nor those the program already said compare with last year. */
export function reviewOrder(check: {
  report: string;
  result: { claims: ClaimLike[]; findings: { claim_id: string; verdict: string; reason_code?: string; book?: { missing?: string } | null }[] };
  own?: { spans: Span[] };
  summary?: { key: { id: string }[] } | null;
}): string[] {
  const noise = quietIds(check);
  for (const f of check.result.findings) if (f.reason_code === 'book_external' && f.book?.missing === 'compared_with_last_year') noise.add(f.claim_id);
  const keys = [...new Set((check.summary?.key ?? []).map((k) => k.id))].filter((id) => !noise.has(id));
  const rest = check.result.claims.filter((c) => !c.parse_reason && !noise.has(c.claim_id) && !keys.includes(c.claim_id)).map((c) => c.claim_id);
  return [...keys, ...(check.own ? related(check.report, check.result.claims, rest, noise) : rest)];
}

/** Numbers in the order a review takes them, those with another number of the report in their paragraph first: a
 *  number alone in its paragraph (a total with no parts nearby) can seldom be checked from the report itself. */
export function related(text: string, claims: ClaimLike[], order: string[], quiet: Set<string>): string[] {
  const breaks: number[] = [];
  for (let at = text.indexOf('\n\n'); at >= 0; at = text.indexOf('\n\n', at + 2)) breaks.push(at);
  const paragraph = (start: number) => {
    let lo = 0;
    let hi = breaks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (breaks[mid] < start) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const where = new Map(claims.map((c) => [c.claim_id, paragraph(c.location.start)]));
  const size = new Map<number, number>();
  for (const c of claims) if (!quiet.has(c.claim_id) && !c.parse_reason) size.set(where.get(c.claim_id)!, (size.get(where.get(c.claim_id)!) ?? 0) + 1);
  const paired = (id: string) => (size.get(where.get(id) ?? -1) ?? 0) > 1;
  return [...order.filter(paired), ...order.filter((id) => !paired(id))];
}
