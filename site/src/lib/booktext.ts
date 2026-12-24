// Plain words for a calculation made from the tables of a workbook. Display only: the values and the verdict come
// from site/engine-py/rcbook.py. Plain module: site/scripts/book-test.mjs imports it directly.
import type { BookCell, BookFilter, BookGap, BookTerm, BookWork, Exact, SubtotalCheck } from '../types';
import { decimalsOf, formatExact, inWritten, writtenUnit } from './num.ts';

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

const negative = (e: Exact) => e.numerator.startsWith('-');
const size = (e: Exact): Exact => ({ ...e, numerator: e.numerator.replace(/^-/, '') });

/** Terms by what each adds: a minus term of a negative amount adds, so −50 − (−30) reads −50 + 30. */
const side = (terms: BookTerm[]) =>
  terms
    .map((t, i) => {
      const down = (t.sign === 'minus') !== negative(t.value);
      // One of the report's own numbers reads as the report writes it: 401.2 亿元, 8.0%.
      return (down ? (i ? ' − ' : '−') : i ? ' + ' : '') + (t.literal ? t.literal.replace(/^[-−]\s*/, '') : show(size(t.value)));
    })
    .join('');

/** 120 + 30 + 5 = 155 · 80 ÷ 120 × 100% ≈ 66.6667% · 3,640 ÷ 5.6875 = 640 */
export function bookFormula(work: BookWork, value: Exact, ratio: boolean, lang: Lang, literal = ''): string {
  const add = work.add ?? [];
  const by = work.divide_by ?? [];
  const f = formatExact(value, { multiply: ratio ? 100 : 1 });
  // In the unit the report writes the number in (亿元, 万人), not in bare yuan or people.
  const written = !ratio && literal && writtenUnit(literal).factor > 1n ? inWritten(value, literal) : '';
  const result = written ? (written.startsWith('≈') ? written : '= ' + written) : (f.exact ? '= ' : '≈ ') + f.text + (ratio ? '%' : '');
  const top = side(add);
  const conv = work.convert ? ` ${work.convert.by === 'multiply' ? '×' : '÷'} ${work.convert.figure}` : '';
  if (by.length)
    return `${add.length > 1 || conv ? `(${top})` : top} ÷ ${by.length > 1 ? `(${side(by)})` : side(by)}${conv}${ratio ? ' × 100%' : ''} ${result}`;
  if (conv) return `${add.length > 1 ? `(${top})` : top}${conv} ${result}`;
  return add.length === 1 && add[0].sign === 'plus' ? `${termText(add[0], lang)} ${result}` : `${top} ${result}`;
}

/** 「收入」第 3 行「金额」7.25: where a cell is, as the data page numbers rows. */
export const cellText = (c: BookCell, lang: Lang) =>
  L(lang, `“${c.table}” row ${c.row + 1}, ${c.column} ${show(c.value)}`, `「${c.table}」第 ${c.row + 1} 行「${c.column}」${show(c.value)}`);

/** Cells that hold a number the check could not calculate: where it may come from. */
export function placesText(places: BookCell[] | undefined, lang: Lang): string {
  if (!places?.length) return '';
  const list = places.map((c) => cellText(c, lang)).join(L(lang, '; ', '；'));
  return L(lang, `This value appears in the tables at: ${list}.`, `这个数在表里出现在：${list}。`);
}

/** How far the reported number is from one reading, and where in the workbook the difference may come from. */
export function gapText(gap: BookGap, lang: Lang): string {
  const n = Number(gap.difference.numerator);
  if (n === 0 && !gap.opposite_sign) return L(lang, 'This reading gives the reported number.', '这种算法正好得到报告的数字。');
  const amount = show({ numerator: String(Math.abs(n)), denominator: gap.difference.denominator });
  const sign = gap.opposite_sign ? L(lang, 'The signs are opposite. ', '正负号相反。') : '';
  if (n === 0) return sign + L(lang, 'Apart from the sign, the amounts are the same.', '除了正负号，数值相同。');
  const how = gap.opposite_sign ? L(lang, 'By size, the', '按绝对值，') : L(lang, 'The', '');
  const head =
    n > 0
      ? L(lang, `${how} report is ${amount} more than this reading.`, `${how}报告比这种算法多 ${amount}。`)
      : L(lang, `${how} report is ${amount} less than this reading.`, `${how}报告比这种算法少 ${amount}。`);
  if (!gap.found.length)
    return (
      sign +
      head +
      L(lang, ' No cell, and no two rows of one column, in any table equal the difference.', '所有数据表里都没有等于这个差额的单元格，也没有两行加起来等于它。')
    );
  const parts = gap.found.map((f) => {
    if (f.side === 'report' && f.claim) {
      const line = f.claim.label ? L(lang, `“${f.claim.label}” `, `「${f.claim.label}」`) : '';
      return n > 0
        ? L(lang, `${line}${f.claim.literal} in the report, which this reading may already have taken out`, `报告里${line}的 ${f.claim.literal}（这种算法用的数可能已经扣除了这一项）`)
        : L(lang, `${line}${f.claim.literal} in the report, which this reading may also include`, `报告里${line}的 ${f.claim.literal}（这种算法用的数可能另外包含了这一项）`);
    }
    const cells = f.rows.map((c) => cellText(c, lang));
    const what = cells.length > 1 ? L(lang, `${cells.join(' plus ')}`, `${cells.join('与')}之和`) : cells[0];
    if (f.side === 'missing') return what + L(lang, ', which this reading leaves out', '（这种算法没算进去）');
    if (f.side === 'extra') return what + L(lang, ', which this reading counts', '（这种算法算进去了）');
    return what;
  });
  const more = gap.more ? L(lang, '; and other combinations', '；还有其他组合') : '';
  return (
    sign +
    head +
    (parts.length === 1
      ? L(lang, ` The difference may come from ${parts[0]}.`, `差额可能来自${parts[0]}。`)
      : L(lang, ` The difference may come from one of: ${parts.join('; ')}${more}.`, `差额可能来自以下几处之一：${parts.join('；')}${more}。`))
  );
}

/** 「销售」小计（第 1–12 行）「金额」1,200.50：一致 / 上面各行加起来是 1,190.50 */
export function subtotalText(c: SubtotalCheck, lang: Lang): string {
  const rows = c.to === c.from + 1 ? `${c.to}` : `${c.from + 1}–${c.to}`;
  const where = L(lang, `“${c.table}” ${c.label} (rows ${rows}), ${c.column} ${c.reported}`, `「${c.table}」${c.label}（第 ${rows} 行）「${c.column}」${c.reported}`);
  if (c.verdict === 'match') return where + L(lang, ': adds up.', '：和上面各行之和一致。');
  if (c.reason_code === 'sign_differs')
    return where + L(lang, `: the rows add up to ${show(c.computed)}, the other sign.`, `：上面各行加起来是 ${show(c.computed)}，正负号相反。`);
  return where + L(lang, `: the rows add up to ${show(c.computed)}.`, `：上面各行加起来是 ${show(c.computed)}。`);
}

/** A converted number that agrees once the rounding of the stated rate is allowed for. */
export const rateNote = (work: BookWork | undefined, lang: Lang) =>
  work?.convert
    ? L(
        lang,
        `Converted with the ${work.convert.figure} the report states; a rate written to that many places can account for the remaining difference.`,
        `按报告写的 ${work.convert.figure} 换算；汇率只写到这几位小数，剩下的差异在它能造成的范围内。`,
      )
    : '';

/** A number of a workbook check typed into its cell with no formula, which nothing in the workbook works out
 *  (owntables.ts enteredKind): the short reason in the list, and the sentence, with the other words of its row. */
export const enteredShort = (lang: Lang) => L(lang, 'Typed in, no formula', '手填的数');
export const enteredNote = (row: string, lang: Lang) =>
  L(
    lang,
    `This number was typed into the workbook, with no formula, and nothing in the workbook works it out: it can only be checked against its own source.${row ? ` Its row says: “${row}”.` : ''}`,
    `这个数在工作簿里是手填的，没有公式，工作簿里也没有能算出它的明细，只能对照它的原始来源。${row ? `同一行写着：“${row}”。` : ''}`,
  );

/** The short reason in the list for each of those kinds. */
export const outsideShort = (kind: 'lastyear' | 'cut' | 'raw', lang: Lang) =>
  kind === 'cut'
    ? L(lang, 'Its checking numbers were cut off', '核对用的数被截掉了')
    : kind === 'raw'
      ? L(lang, 'A figure the report gives', '报告给出的原始数')
      : L(lang, 'Compared with last year', '和上年的比较');

/** Why a number of a report checked against itself has no verdict, by how it is shown (owntables.ts outsideKind). */
export const outsideNote = (kind: 'lastyear' | 'cut' | 'raw', lang: Lang) =>
  kind === 'cut'
    ? L(
        lang,
        'The numbers that would check it were cut off when the web page was printed (marked ⟨…⟩), and neither this file nor the original page gave them back.',
        '用来核对它的数在打印网页时被截掉了（文中标 ⟨…⟩ 处），本文件和原网页都没能补回来。',
      )
    : kind === 'raw'
      ? L(
          lang,
          'Nothing in the report works it out (parts, a total, a share or a growth rate): it is a figure the report gives, to be checked against its source.',
          '报告里没有能算出它的数（分项、总数、占比或增速），这是报告给出的原始数，只能对照原始来源。',
        )
      : L(lang, 'It compares with last year, and last year’s figure is not in the report.', '这是和上年的比较，需要上年数据，报告里没有。');

/** A number a share or rate of its sentence is worked out from, and that share or rate agrees. */
export const relationNote = (work: BookWork | undefined, lang: Lang) =>
  work?.relation
    ? L(
        lang,
        `The ${work.relation.literal} in the same sentence is worked out from this number and agrees with the report.`,
        `同一句里的 ${work.relation.literal} 是用这个数算的，算出来与报告一致。`,
      )
    : '';

/** A number that agrees as the same row's other number converted with the rate the report states. */
export const rowNote = (work: BookWork | undefined, lang: Lang) =>
  work?.from_row && work.convert
    ? L(
        lang,
        `Calculated as the ${work.from_row} on the same row of the report, which agrees with the tables, ${work.convert.by === 'multiply' ? 'times' : 'divided by'} the ${work.convert.figure} the report states.`,
        `按报告同一行的 ${work.from_row}（与数据一致）${work.convert.by === 'multiply' ? '乘以' : '除以'}报告写的 ${work.convert.figure} 计算。`,
      )
    : '';

/** Why a request of a review did not go through, in words: the end of "the request …". */
const STOPPED: Record<string, [string, string]> = {
  usage_limit: ['hit the usage limit of the key’s account', '遇到了密钥账户的用量上限'],
  no_credit: ['found no credit left on the key’s account', '遇到密钥账户余额不足'],
  timeout: ['took too long', '等待太久'],
  network: ['could not reach the model', '连不上模型'],
  overloaded: ['found the model busy', '遇到模型繁忙'],
  rate_limited: ['was refused for coming too often', '太频繁，被拒绝了'],
  relay_refused: ['was outside what checking without a key supports', '超出了免密钥复核的范围'],
  too_large: ['was too long', '内容太长'],
  invalid_model_response_schema: ['got a reply that did not fit', '收到的回复格式不对'],
};

/** A reading that agrees only within the rounding of the report's own numbers: "8.0% has one decimal place, so the
 *  number worked back from it lies between … and …; the report's number is in that range." */
export function rangeNote(work: BookWork | undefined, literal: string, lang: Lang): string {
  const r = work?.range;
  if (!r) return '';
  const low = inWritten(r.low, literal).replace(/^≈ /, '');
  const high = inWritten(r.high, literal).replace(/^≈ /, '');
  const dp = r.coarse ? decimalsOf(r.coarse) : null;
  const why = r.coarse
    ? lang === 'zh'
      ? `${r.coarse} ${dp ? `只有${['', '一', '两', '三'][dp] ?? dp}位小数` : '是整数'}，`
      : `${r.coarse} is written ${dp ? `to ${dp} decimal place${dp > 1 ? 's' : ''}` : 'as a whole number'}, so `
    : '';
  return L(
    lang,
    `${why}the value worked out from the report's rounded numbers lies between ${low} and ${high}; the reported number is in that range.`,
    `${why}用报告里取整后的数算出的范围是 ${low} 到 ${high}，报告值在范围内。`,
  );
}

/** A figure per head over the average population: "start = end + decrease, average = …". */
export function averageNote(work: BookWork | undefined, lang: Lang): string {
  const p = work?.per_capita;
  if (!p?.average || !p.start || !p.change) return '';
  const unit = writtenUnit(p.end);
  const fmt = (e: Exact) => inWritten(e, p.end).replace(/^≈ /, '');
  const start = fmt(p.start);
  const average = fmt(p.average);
  const end = p.end + (unit.suffix ? '' : '');
  return L(
    lang,
    `Divided by the average population over the year: ${start} at its start (${end} at its end, ${p.direction === '减少' || p.direction === '下降' ? 'after a decrease' : 'after an increase'} of ${p.change}), ${average} on average.`,
    `按年平均人口计算：年初 ${start}（年末 ${end}，比上年末${p.direction}${p.change}），平均 ${average}。`,
  );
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
      detail: [work?.missing, placesText(work?.places, lang)].filter(Boolean).join(' ') || null,
    };
  if (code === 'book_external')
    return {
      short: L(lang, 'Needs outside data', '需要外部数据'),
      headline: work?.outside
        ? L(
            lang,
            'The report says this number comes from a source the workbook does not hold: checking it needs that source.',
            '报告说这个数来自工作簿以外的来源，工作簿里没有能算出它的数据，要用那个来源核对。',
          )
        : L(
            lang,
            'The report’s own numbers cannot give this one: checking it needs data from outside the report.',
            '只用报告里的数算不出这个数，需要报告以外的数据才能核对。',
          ),
      detail:
        work?.missing === 'compared_with_last_year'
          ? L(lang, 'It compares with last year, and last year’s value is not in the report.', '这是和上年的比较，报告里没有上年的数。')
          : work?.missing === 'needs_two_rates'
            ? L(lang, 'A change in percentage points needs both rates; the report gives only the change.', '百分点的变化要用两期的比率相减，报告里只写了变化。')
            : work?.missing || null,
    };
  if (code === 'book_per_capita')
    return {
      short: L(lang, 'Per head: basis unclear', '人均值口径'),
      headline: L(
        lang,
        'A figure per head is usually divided by the average population over the year; the report gives only the population at the year’s end, so there is no verdict.',
        '人均值通常按年平均人口计算，报告只给了年末人口，所以不下结论。',
      ),
      detail: null,
    };
  if (code === 'book_own_unclear' && work?.clipped)
    return {
      short: L(lang, 'Text cut off', '文字被截断'),
      headline: L(
        lang,
        'A line the printed page cut off (⟨…⟩) lies between this number and the numbers it is worked out from; a part, or the words that tell the items apart, may be lost there. It does not come out, so there is no verdict.',
        '这个数和算它用到的数之间有一行被打印时截掉了（⟨…⟩），可能少了一部分，或者丢了说明是哪一项的文字。算出来对不上，所以不下结论。',
      ),
      detail: null,
    };
  if (code === 'book_own_rounding' && work?.boundary) {
    const b = work.boundary;
    const steps = !b.step
      ? ['', '']
      : b.how === 'half_even'
        ? [` (rounding first to ${b.step}, then half to even, gives ${b.reported})`, `（先保留到 ${b.step}，再按“四舍六入五成双”取一位，就是 ${b.reported}）`]
        : [` (rounding first to ${b.step}, then half up, gives ${b.reported})`, `（先保留到 ${b.step}，再四舍五入取一位，就是 ${b.reported}）`];
    return {
      short: L(lang, 'Off only in rounding', '差在取整'),
      headline: L(
        lang,
        `Worked out from the report’s numbers it is ${b.value}, which rounds to ${b.rounded}; the report writes ${b.reported}. They differ only in the last place, right at the edge between two roundings${steps[0]}, so there is no verdict.`,
        `按报告里的数算出 ${b.value}，四舍五入应写 ${b.rounded}，报告写 ${b.reported}，只差末位，正好在取整的边界上${steps[1]}，所以不下结论。`,
      ),
      detail: null,
    };
  }
  if (code === 'book_own_unclear' && work?.near)
    return {
      short: L(lang, 'Basis may differ', '口径可能不同'),
      headline: L(
        lang,
        `Worked out from the report’s numbers it is ${work.near.value}; the report writes ${work.near.reported}. They are within one unit of the last place, a little more than rounding explains; the report’s numbers are rounded and may rest on another basis (the year’s end or the average, say), so there is no verdict.`,
        `按报告里的数算出 ${work.near.value}，报告写 ${work.near.reported}，相差不到末位一个单位，比取整能解释的多一点。这些数是取整后的，口径也可能不同（例如用年末数还是平均数），所以不下结论。`,
      ),
      detail: null,
    };
  if (code === 'book_own_unclear')
    return {
      short: L(lang, 'Basis may differ', '口径可能不同'),
      headline: L(
        lang,
        'This number is worked out through a ratio, a rate or a conversion of the report’s own numbers, which are rounded and may rest on another basis (the year’s end or the average, say). It does not come out, but in an official report that more likely means the reading is wrong, so there is no verdict.',
        '这个数要用报告里的比率、增速或换算来算，这些数是取整后的，口径也可能不同（例如用年末数还是平均数）。算出来对不上，但官方报告里出现这种情况，更可能是读法不对，所以不下结论。',
      ),
      detail: null,
    };
  if (code === 'book_quota')
    return work?.stopped === 'relay_limit'
      ? {
          short: L(lang, 'Free allowance used up', '免费额度用完'),
          headline: L(
            lang,
            'Today’s free allowance was used up, so this number was not checked. It is checked the next time the page opens, or now with your own key in Settings.',
            '今天的免费额度用完了，这个数没有核对。下次打开时会接着核对，也可以在"设置"里填入自己的密钥。',
          ),
          detail: null,
        }
      : {
          short: L(lang, 'Request failed', '请求没有成功'),
          headline: L(
            lang,
            `The request ${STOPPED[work?.stopped ?? '']?.[0] ?? 'did not succeed'}, so this number was not checked. It is tried again the next time the page opens.`,
            `请求${STOPPED[work?.stopped ?? '']?.[1] ?? '没有成功'}，这个数没有核对。下次打开时会再试。`,
          ),
          detail: null,
        };
  if (code === 'book_crashed')
    return {
      short: L(lang, 'Program error', '程序出错'),
      headline: L(lang, 'The program failed while checking this number, so there is no verdict.', '程序核对这个数时出错，没有结论。'),
      detail: null,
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
      detail: placesText(work?.places, lang) || null,
    };
  if (code === 'book_rate_close' && work?.convert)
    return {
      short: L(lang, 'Converted, slightly off', '换算后略有差异'),
      headline: L(
        lang,
        `Converted with the ${work.convert.figure} the report states, the tables come within 0.1% of the number, but further off than rounding the rate can explain, so there is no verdict.`,
        `按报告写的 ${work.convert.figure} 换算后，和报告只差不到千分之一，但超出了汇率取整能造成的范围，所以不下结论。`,
      ),
      detail: work.gap ? gapText(work.gap, lang) : null,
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
  if (code === 'book_unit' && work?.unit) {
    const k = work.unit.factor.toLocaleString('en-US');
    const unit = work.unit.factor === 100 ? L(lang, 'percent', '百分数') : work.unit.factor === 1000 ? L(lang, 'thousands', '千') : L(lang, 'ten thousands', '万');
    return {
      short: L(lang, 'Another unit', '单位不同'),
      headline:
        work.unit.times === 'times'
          ? L(
              lang,
              `The tables give the reported number divided by ${k}: the report seems to count in ${unit}, so there is no verdict.`,
              `按数据算出的数乘以 ${k} 正好等于报告数字：两边的单位可能差了 ${k} 倍（${unit}），所以不下结论。`,
            )
          : L(
              lang,
              `The tables give ${k} times the reported number: the report seems to count in ${unit}, so there is no verdict.`,
              `按数据算出的数除以 ${k} 正好等于报告数字：报告可能是以${unit}为单位写的，所以不下结论。`,
            ),
      detail: null,
    };
  }
  if (code === 'book_rounding' && work?.rounding)
    return {
      short: L(lang, 'Rounded row by row', '舍入方式不同'),
      headline: L(
        lang,
        `Rounding each row to the places the report writes and then adding gives ${show(work.rounding.value)}, the reported number; adding first and rounding once does not. The report seems to add the rounded rows, so there is no verdict.`,
        `把每一行先按报告写的位数四舍五入再相加，正好得到报告数字 ${show(work.rounding.value)}；先相加再四舍五入则对不上。报告可能是把舍入后的各行加起来的，所以不下结论。`,
      ),
      detail: null,
    };
  return null;
}
