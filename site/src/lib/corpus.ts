// A data table checked on its own, with no report: what each column is, whether the table holds statistics at all, and
// the rows kept so a very large file does not hold up the page. A text corpus (ids, titles, web addresses, long text)
// has no number to check: its ids and the numbers inside its text are not statistics. Plain module:
// site/scripts/regression-test.mjs imports it directly.
import type { BookTable, Summary } from '../types';

export type ColumnRole = 'id' | 'url' | 'text' | 'label' | 'date' | 'number' | 'empty';

const NUMBER = /^[-+−(]?[$€£¥]?\s?[\d,]*\.?\d+%?\)?$/;
const URL = /^(?:https?:\/\/|www\.)\S+$/i;
const DATE = /^(?:19|20)\d{2}[-/.年]\d{1,2}/;
const ID_NAME = /^(?:id|_id|uid|uuid|key|no\.?|编号|序号|代码|单号|订单号|sku|asin|#\d*)$|[a-z_](?:_id|Id|ID)$/i;
/** A cell this long is text to read, not a value. */
export const LONG = 120;
/** The most rows of a table kept for a check with no report; the rest are counted and left out. */
export const ALONE_ROWS = 10_000;
/** Longer text cells are cut to this many characters when kept, so a large corpus stays light. */
const CELL_CHARS = 300;

/** What a column holds, from its name and cells. */
export function columnRole(name: string, cells: string[]): ColumnRole {
  const values = cells.map((x) => x.trim()).filter(Boolean);
  if (!values.length) return 'empty';
  const share = (test: (v: string) => boolean) => values.filter(test).length / values.length;
  if (share((v) => URL.test(v)) >= 0.8) return 'url';
  if (share((v) => DATE.test(v)) >= 0.8) return 'date';
  const average = values.reduce((n, v) => n + v.length, 0) / values.length;
  if (share((v) => v.length >= LONG) >= 0.3 || average >= 80) return 'text';
  const unique = new Set(values).size === values.length;
  if (share((v) => NUMBER.test(v)) >= 0.8) {
    // An id: its name says so, or every value is a different whole number, counting up.
    const whole = values.every((v) => /^\d+$/.test(v));
    const up = whole && values.length >= 20 && values.every((v, i) => i === 0 || Number(v) > Number(values[i - 1]));
    return ID_NAME.test(name.trim()) || (unique && up) ? 'id' : 'number';
  }
  return ID_NAME.test(name.trim()) && unique ? 'id' : 'label';
}

export const columnRoles = (t: BookTable): ColumnRole[] => t.headers.map((h, i) => columnRole(h, t.rows.map((r) => r[i] ?? '')));

/** Whether a table has statistics: a column of numbers that is not an id. */
export const hasStatistics = (t: BookTable) => columnRoles(t).includes('number');

/** Whether a table is text to read: no statistics, and a column of long text or web addresses. */
export function isCorpus(t: BookTable): boolean {
  const roles = columnRoles(t);
  return !roles.includes('number') && (roles.includes('text') || roles.includes('url'));
}

export type Kept = { name: string; rows: number; kept: number };

/** The tables as kept for a check with no report: at most ALONE_ROWS rows each, long text cells cut, and only the total
 *  rows that close rows still kept. Says how many rows each table had. */
export function keepRows(tables: BookTable[]): { tables: BookTable[]; kept: Kept[] } {
  const cut = (r: string[]) => r.map((x) => (x.length > CELL_CHARS ? x.slice(0, CELL_CHARS) + '…' : x));
  return {
    tables: tables.map((t) => {
      const rows = t.rows.slice(0, ALONE_ROWS).map(cut);
      const totals = t.totals?.filter((x) => x.to <= rows.length);
      return { ...t, rows, ...(t.totals ? { totals } : {}) };
    }),
    kept: tables.map((t) => ({ name: t.name, rows: t.rows.length, kept: Math.min(t.rows.length, ALONE_ROWS) })),
  };
}

/** The text the summary and questions read for a check with no report: each table's name, size, columns and first
 *  rows, cells cut short. It stands in for the report; nothing in it is checked. */
export function tablesText(tables: BookTable[], kept: Kept[]): string {
  const cell = (x: string) => (x.length > 60 ? x.slice(0, 60) + '…' : x).replace(/\s+/g, ' ');
  return tables
    .slice(0, 6)
    .map((t, k) => {
      const size = kept[k] && kept[k].kept < kept[k].rows ? `${kept[k].rows} 行（读入前 ${kept[k].kept} 行）` : `${t.rows.length} 行`;
      const lines = [t.headers, ...t.rows.slice(0, 12)].map((r) => r.map(cell).join('\t'));
      return [`数据表「${t.name}」，${size}，${t.headers.length} 列`, ...lines].join('\n\n');
    })
    .join('\n\n') + '\n';
}

const ROLE_WORDS: Record<ColumnRole, [string, string]> = {
  id: ['an id for each row, not a statistic', '编号，每行一个，不是统计数字'],
  url: ['a web address', '网址'],
  text: ['text to read; numbers inside it are not statistics', '正文（长文本，里面的数字不当作统计数字）'],
  label: ['short text, such as a title or a name', '短文字，例如标题或名称'],
  date: ['a date', '日期'],
  number: ['numbers', '数字'],
  empty: ['empty', '空列'],
};
const KIND_WORDS: Partial<Record<ColumnRole, [string, string]>> = {
  id: ['ids', '编号'],
  label: ['titles', '标题'],
  url: ['web addresses', '网址'],
  text: ['text', '正文'],
};

/** The program's own summary of tables with no statistics: what they are and that nothing in them can be checked. No
 *  model request is needed for it. Null when a table has statistics, which the model summarises. */
export function plainSummary(tables: BookTable[], kept: Kept[], lang: 'en' | 'zh'): Summary | null {
  if (!tables.length || tables.some(hasStatistics)) return null;
  const L = (w: [string, string]) => (lang === 'zh' ? w[1] : w[0]);
  const roles = tables.map(columnRoles);
  const kinds = [...new Set(roles.flat())].flatMap((r) => (KIND_WORDS[r] ? [L(KIND_WORDS[r]!)] : []));
  const corpus = tables.some(isCorpus);
  const headline = corpus
    ? lang === 'zh'
      ? `这是一份文本资料（${kinds.join('、')}），没有可以核对的数字。`
      : `This is a text collection (${kinds.join(', ')}); it has no numbers to check.`
    : lang === 'zh'
      ? '这份表格里没有统计数字，没有可以核对的数字。'
      : 'This table holds no statistics, so there are no numbers to check.';
  const points = tables.map((t, k) => {
    const part = kept[k] && kept[k].kept < kept[k].rows;
    return lang === 'zh'
      ? `「${t.name}」共 ${kept[k]?.rows ?? t.rows.length} 行、${t.headers.length} 列${part ? `；表格很大，只读入了前 ${kept[k].kept} 行` : ''}。`
      : `"${t.name}" has ${kept[k]?.rows ?? t.rows.length} rows and ${t.headers.length} columns${part ? `; it is large, so only the first ${kept[k].kept} rows were read` : ''}.`;
  });
  const columns = tables.flatMap((t, k) => t.headers.map((h, i) => ({ name: tables.length > 1 ? `${t.name} · ${h}` : h, meaning: L(ROLE_WORDS[roles[k][i]]) })));
  return { headline, points, columns: columns.slice(0, 12), key: [] };
}
