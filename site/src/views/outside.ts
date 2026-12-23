// A number that needs data the report does not give (last year's value, a figure the report publishes for the first
// time), shown apart from the numbers that could not be settled. Display only: its verdict stays unresolved, as the
// engine, the evaluations and the command line have it; the page and its exports show it in grey as 需外部数据 and
// count it on its own. Plain module: site/scripts/regression-test.mjs imports it.
import type { Block, Doc } from '../lib/docwrite';

type ItemLike = { verdict: string; finding: { reason_code?: string | null }; outside?: string };

/** The program (a comparison with last year) or the model said the number needs data from outside the report; or a
 *  figure per head the report gives only the year-end population for, when its definition takes the year's average. */
export const needsOutside = (i: ItemLike) =>
  i.verdict === 'unresolved' && (i.finding.reason_code === 'book_external' || i.finding.reason_code === 'book_per_capita');

/** How a number is shown: match, mismatch, unresolved, or outside; in a report checked against itself, outside is
 *  told apart by its cause (lib/owntables.ts outsideKind): lastyear, cut or raw. */
export const shownOf = (i: ItemLike) => i.outside ?? (needsOutside(i) ? 'outside' : i.verdict);

/** The ways a number can be shown for want of data, in the order of the count strip. */
export const OUTSIDE_KINDS = ['cut', 'raw', 'outside', 'lastyear'] as const;

/** The words of each way a number is shown. */
export const SHOWN: Record<string, [string, string]> = {
  match: ['Match', '一致'],
  mismatch: ['Mismatch', '不一致'],
  unresolved: ['Needs review', '待确认'],
  outside: ['Needs outside data', '需外部数据'],
  cut: ['Text cut off', '原文被截断'],
  raw: ['Source figure', '原始数据'],
  lastyear: ['Needs last year’s data', '需要上年数据'],
};

/** The English words after a count of each. */
const COUNTED: Record<string, string> = { outside: 'need outside data', cut: 'with text cut off', raw: 'source figures', lastyear: 'need last year’s data' };

/** Counts by how the numbers are shown. */
export function shownCounts(items: ItemLike[]) {
  const out: Record<string, number> = { match: 0, mismatch: 0, unresolved: 0, outside: 0, cut: 0, raw: 0, lastyear: 0 };
  for (const i of items) out[shownOf(i)]++;
  return out;
}

/** The count strip of a check: the first box and the boxes by verdict count the same numbers. A workbook check counts
 *  every number it checked, as its list does (the key numbers are only shown first); another check counts the numbers
 *  shown, the key numbers alone when the page is narrowed to them. */
export function stripCounts(items: ItemLike[], visible: ItemLike[], book: boolean): Record<string, number> & { all: number } {
  const counted = book ? items : visible;
  return { ...shownCounts(counted), all: counted.length };
}

/** The numbers the list shows under a count box: the numbers that box counts. All of them under the first box is the
 *  numbers shown (the key numbers first when the page is narrowed to them). */
export function listedOf<T extends ItemLike>(items: T[], visible: T[], book: boolean, filter: string): T[] {
  if (filter === 'all') return visible;
  return (book ? items : visible).filter((i) => shownOf(i) === filter);
}

/** The export of a check (lib/exports.ts checkDoc) with the numbers that need outside data shown as on the page: their
 *  verdict cell says 需外部数据 (in a report checked against itself, 原文被截断, 原始数据 or 需要上年数据), and the count
 *  line counts each apart from 待确认. The rows of the export's table follow model.items, one row each. */
export function outsideApart(doc: Doc, items: ItemLike[], lang: 'en' | 'zh'): Doc {
  const word = (k: string) => SHOWN[k][lang === 'zh' ? 1 : 0];
  const heading = doc.blocks.findIndex((b) => 'heading' in b && (b.heading === '核验结果' || b.heading === 'Numbers checked'));
  if (heading < 0) return doc;
  const blocks: Block[] = doc.blocks.map((b, k) => {
    if (k === heading + 1 && 'text' in b) {
      const c = shownCounts(items);
      const outside = OUTSIDE_KINDS.filter((k) => c[k])
        .map((k) => (lang === 'zh' ? `，${word(k)} ${c[k]}` : `, ${c[k]} ${COUNTED[k]}`))
        .join('');
      return {
        text:
          lang === 'zh'
            ? `共 ${items.length} 个数字：不一致 ${c.mismatch}，待确认 ${c.unresolved}${outside}，一致 ${c.match}。`
            : `${items.length} numbers: ${c.mismatch} mismatch, ${c.unresolved} need review${outside}, ${c.match} match.`,
      };
    }
    if (k === heading + 2 && 'table' in b) {
      const at = b.table[0].indexOf(lang === 'zh' ? '结论' : 'Verdict');
      if (at < 0) return b;
      return { table: b.table.map((row, n) => (n > 0 && items[n - 1] && needsOutside(items[n - 1]) ? row.map((x, j) => (j === at ? word(shownOf(items[n - 1])) : x)) : row)) };
    }
    return b;
  });
  return { ...doc, blocks };
}
