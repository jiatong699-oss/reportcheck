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
    // A title line ("表1\t…") is not a row.
    let first = i;
    while (first < j && TITLE.test(lines[first].text)) first++;
    const run = lines.slice(first, j);
    if (run.filter((l) => /\d/.test(l.text)).length >= 2) {
      const width = Math.max(...run.map((l) => cells(l).length));
      let header: string[] | null = null;
      let k = first;
      if (/\d/.test(run[0].text)) {
        // The header above: short lines back to the title, their cells together as wide as the rows.
        const above: string[] = [];
        while (k > 0 && !TITLE.test(lines[k - 1].text) && lines[k - 1].text.length <= HEADER_LINE * Math.max(1, cells(lines[k - 1]).length) && above.length < width) {
          above.unshift(...cells(lines[k - 1]));
          k--;
        }
        if (above.length === width) header = above;
        else k = first;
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
