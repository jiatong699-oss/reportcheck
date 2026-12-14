// Plain words for a calculation made from the tables of a workbook. Display only: the values and the verdict come
// from site/engine-py/rcbook.py. Plain module: site/scripts/book-test.mjs imports it directly.
import type { BookFilter, BookTerm, BookWork, Exact } from '../types';
import { formatExact } from './num.ts';

type Lang = 'en' | 'zh';
const L = (lang: Lang, en: string, zh: string) => (lang === 'zh' ? zh : en);
const FN: Record<BookTerm['function'], [string, string]> = {
  sum: ['total of', '合计'],
  count: ['number of rows', '行数'],
  distinct: ['different values of', '不同值的个数'],
  max: ['largest', '最大值'],
  min: ['smallest', '最小值'],
};

export const show = (e: Exact) => {
  const f = formatExact(e);
  return (f.exact ? '' : '≈ ') + f.text;
};

export function filterText(f: BookFilter, lang: Lang): string {
  return 'values' in f
    ? `${f.column}${L(lang, ' is ', '为')}${f.values.join(L(lang, ' or ', ' 或 '))}`
    : L(lang, `${f.column} from ${f.from} to ${f.to}`, `${f.column}从 ${f.from} 到 ${f.to}`);
}

/** What one term takes: the column and function, then the rows it is limited to. */
export function termText(term: BookTerm, lang: Lang): string {
  const what =
    term.function === 'count'
      ? L(lang, ...FN.count)
      : lang === 'zh'
        ? `${term.column}${FN[term.function][1]}`
        : `${FN[term.function][0]} ${term.column}`;
  if (!term.filters.length) return what;
  const rows = term.filters.map((f) => filterText(f, lang)).join(L(lang, ', ', '，'));
  return L(lang, `${what} (${rows})`, `${what}（${rows}）`);
}

const side = (terms: BookTerm[]) => terms.map((t, i) => (t.sign === 'minus' ? (i ? ' − ' : '−') : i ? ' + ' : '') + show(t.value)).join('');

/** 120 + 30 + 5 = 155 · 80 ÷ 120 × 100% ≈ 66.6667% */
export function bookFormula(work: BookWork, value: Exact, ratio: boolean, lang: Lang): string {
  const add = work.add ?? [];
  const by = work.divide_by ?? [];
  const f = formatExact(value, { multiply: ratio ? 100 : 1 });
  const result = (f.exact ? '= ' : '≈ ') + f.text + (ratio ? '%' : '');
  const top = side(add);
  if (by.length)
    return `${add.length > 1 ? `(${top})` : top} ÷ ${by.length > 1 ? `(${side(by)})` : side(by)}${ratio ? ' × 100%' : ''} ${result}`;
  return add.length === 1 && add[0].sign === 'plus' ? `${termText(add[0], lang)} ${result}` : `${top} ${result}`;
}

/** Why a number of a workbook check has no verdict: a title, and a sentence. */
export function bookReason(
  code: string,
  work: BookWork | undefined,
  lang: Lang,
): { short: string; headline: string; detail: string | null } | null {
  if (code === 'book_pending')
    return {
      short: L(lang, 'Not checked yet', '还没有核对'),
      headline: L(lang, 'This number has not been checked yet.', '这个数字还没有核对。'),
      detail: null,
    };
  if (code === 'book_missing')
    return {
      short: L(lang, 'No calculation found', '没找到算法'),
      headline: L(lang, 'No way to calculate this number from the workbook was found.', '没找到用工作簿算出这个数字的方法。'),
      detail: work?.missing || null,
    };
  if (code === 'book_unclear')
    return {
      short: L(lang, 'Two possible calculations', '算法不确定'),
      headline: L(
        lang,
        'Two separate readings gave different calculations, so there is no verdict.',
        '分开判断了两次，得到的算法不同，所以不下结论。',
      ),
      detail: null,
    };
  if (code === 'book_failed')
    return {
      short: L(lang, 'Not calculated', '没能算出'),
      headline: L(lang, 'No calculation from the tables worked for this number.', '没能用工作簿里的表格算出这个数字。'),
      detail: null,
    };
  if (code === 'book_scale' && work?.scale) {
    const f = work.scale.factor;
    const times = work.scale.times === 'times';
    return {
      short: L(lang, 'Another currency or unit', '币种或单位不同'),
      headline: times
        ? L(
            lang,
            `The tables give ${f} times the reported number, and the report states ${f}: it is converted, so there is no verdict.`,
            `按数据算出的数是报告数字的 ${f} 倍，报告里正好写了 ${f}，是换算过的数字，所以不下结论。`,
          )
        : L(
            lang,
            `The reported number is ${f} times what the tables give, and the report states ${f}: it is converted, so there is no verdict.`,
            `报告数字是按数据算出的数的 ${f} 倍，报告里正好写了 ${f}，是换算过的数字，所以不下结论。`,
          ),
      detail: null,
    };
  }
  return null;
}
