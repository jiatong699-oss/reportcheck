// View model for the evidence-first interface. Display only: verdicts and numbers come from the engine result.
import type { Check } from '../types';
import type { Lang } from '../i18n';
import { buildView, humanColumn, type CheckView, type ClaimView } from './explain';
import { formatExact, formatRaw, inWritten, writtenUnit } from './num';
import { conflicts } from './conflicts';
import { enteredKind, outsideKind, quietIds, rowWords } from './owntables';
import { averageNote, bookFormula, bookReason, enteredNote, enteredShort, outsideNote, outsideShort, rangeNote, rateNote, relationNote, rowNote } from './booktext';

export type Item = ClaimView & {
  short: string;
  note: string;
  /** In a report checked against itself, a number it cannot settle: compared with last year, its checking numbers
   *  lost at a cut line, or a figure the report gives with nothing to work it out from. */
  outside?: 'lastyear' | 'cut' | 'raw';
  formulaText: string | null;
  line: number;
  cellRefs: string[];
};

export type Model = CheckView & {
  /** Places where the report gives the same figure differently. */
  conflicts: Item[][];
  items: Item[];
  metricCol: (row: number, col: number) => string;
  unitSummary: string;
  periodOrder: string | null;
};

const L = (lang: Lang, en: string, zh: string) => (lang === 'zh' ? zh : en);

/** Unit text, or '' when it only repeats the column name (e.g. orders / orders). */
export function unitLabel(name: string, unit?: string | null): string {
  if (!unit) return '';
  if (unit === 'ratio') return '%';
  return unit.toLowerCase() === humanColumn(name).toLowerCase() ? '' : unit;
}

export function colLetter(i: number): string {
  let s = '';
  i += 1;
  while (i > 0) {
    const m = (i - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    i = Math.floor((i - 1) / 26);
  }
  return s;
}

/** CSV line of a data row (header is line 1). */
export const csvLine = (row: number) => row + 2;

function shortTitle(v: ClaimView, lang: Lang): string {
  const op = v.finding.resolution?.operation;
  const kind =
    op === 'pct_change'
      ? L(lang, 'Growth rate', '增幅')
      : op === 'diff'
        ? L(lang, 'Difference', '差值')
        : op === 'sum'
          ? L(lang, 'Total', '合计')
          : op === 'share'
            ? L(lang, 'Share', '占比')
            : L(lang, 'Value', '数值');
  if (v.verdict === 'match') return lang === 'zh' ? `${kind}一致` : `${kind} matches`;
  if (v.verdict === 'mismatch') {
    if (v.finding.reason_code === 'direction_differs') return L(lang, 'Direction mismatch', '方向不一致');
    if (v.finding.reason_code === 'unit_incompatible') return L(lang, 'Unit mismatch', '单位不一致');
    if (v.finding.reason_code === 'sign_differs') return L(lang, 'Sign differs', '符号不同');
    return lang === 'zh' ? `${kind}不一致` : `${kind} mismatch`;
  }
  const code = v.finding.reason_code;
  const book = bookReason(code, v.finding.book, lang);
  if (book) return book.short;
  if (code === 'mapping_ambiguous') {
    const slot = v.finding.missing_slots?.[0];
    return slot === 'entity'
      ? L(lang, 'Unclear subject', '对象不明确')
      : slot === 'period'
        ? L(lang, 'Unclear periods', '期间不明确')
        : slot === 'metric'
          ? L(lang, 'Unclear column', '指标不明确')
          : L(lang, 'Unclear meaning', '含义不明确');
  }
  if (code === 'pp_or_relative_ambiguous') return L(lang, 'Percent or percentage points?', '百分比含义不明确');
  if (code.startsWith('unsupported') || v.claim.parse_reason) return L(lang, 'Not a kind the program checks', '不在核验范围内');
  return L(lang, 'Needs review', '待确认');
}

function precisionNote(v: ClaimView, lang: Lang): string {
  const q = v.finding.precision?.effective_quantum;
  const unit = v.finding.expected?.unit;
  let step = '';
  if (q) {
    const f = formatExact(q, { multiply: unit === 'ratio' ? 100 : 1, maxDp: 6 }).text;
    // A number written in 亿元 is compared to the nearest 1 亿元, not "to the nearest 100,000,000".
    const written = unit !== 'ratio' && writtenUnit(v.claim.literal).factor > 1n ? inWritten(q, v.claim.literal, 6).replace(/^≈ /, '') : '';
    step = unit === 'ratio' ? `${f}${v.finding.expected?.quantity_kind === 'rate_difference' ? ' pp' : '%'}` : written || f;
  }
  let s = step
    ? L(lang, `Compared at the precision written in the report (to the nearest ${step}).`, `按报告写出的精度比较（精确到 ${step}）。`)
    : L(lang, 'Compared at the precision written in the report.', '按报告写出的精度比较。');
  if (v.finding.warnings.includes('midpoint_rounding_convention')) {
    s +=
      ' ' +
      L(
        lang,
        'The exact value is a halfway case; both half-up and half-even rounding are accepted.',
        '精确值位于舍入中点；兼容四舍五入与中点取偶。',
      );
  }
  return s;
}

function plain(raw: string) {
  return formatRaw(raw);
}

export function buildModel(check: Check, lang: Lang): Model {
  const view = buildView(check, lang);
  const { table, columns } = view;
  const metricCols = new Set(columns.filter((c) => c.role === 'metric').map((c) => table.headers.indexOf(c.name)));
  // Dates, codes and list numbers the rules could not place are not figures to check: no mark, no count, no re-check.
  const noise = quietIds(check);
  // Against a whole workbook the numbers the review checks are shown: the key numbers and the rest up to its cap.
  const reviewed = [...(check.summary?.key.map((k) => k.id) ?? []), ...(check.bookIds ?? [])];
  // Before a summary or a review exists, every number is shown as not yet checked rather than none.
  const key = check.book && reviewed.length ? new Set(reviewed) : null;
  const items: Item[] = view.claims
    .filter((v) => !noise.has(v.claim.claim_id) && (!key || key.has(v.claim.claim_id)))
    .map((v, index) => {
      const res = v.finding.resolution;
      const metric = columns.find((c) => c.column_id === res?.metric);
      const sel = v.finding.steps.filter((s) => s.op === 'select');
      let formulaText: string | null = null;
      if (v.finding.expected && sel.length) {
        const raw = sel.map((s) => plain(s.raw ?? ''));
        const unit = metric?.unit && metric.unit !== 'ratio' ? ` ${metric.unit}` : '';
        const scale = metric?.input_scale && metric.input_scale !== '1' ? ` × ${metric.input_scale}` : '';
        const result = formatExact(v.finding.expected.exact, { multiply: v.finding.expected.unit === 'ratio' ? 100 : 1, maxDp: 4 });
        const r =
          (result.exact ? '' : '≈ ') +
          result.text +
          (v.finding.expected.unit === 'ratio' ? (v.finding.expected.quantity_kind === 'rate_difference' ? ' pp' : '%') : unit);
        const op = res?.operation;
        if (op === 'pct_change') formulaText = `(${raw[1]} − ${raw[0]}) ÷ ${raw[0]} × 100% = ${r}`;
        else if (op === 'diff') formulaText = `(${raw[1]} − ${raw[0]})${scale} = ${r}`;
        else if (op === 'sum') formulaText = `${raw.join(' + ')}${scale} = ${r}`;
        else if (op === 'share')
          formulaText = `${raw.length > 2 ? '(' + raw.slice(0, -1).join(' + ') + ')' : raw[0]} ÷ ${raw[raw.length - 1]} × 100% = ${r}`;
        else
          formulaText = `${v.scope ? v.scope + ' · ' : ''}${metric ? humanColumn(metric.name) : ''}${scale ? ` (${raw[0]}${scale})` : ''} = ${r}`;
        if (op === 'diff' && !scale) formulaText = `${raw[1]} − ${raw[0]} = ${r}`;
      }
      if (v.finding.book?.add && v.finding.expected)
        formulaText = bookFormula(v.finding.book, v.finding.expected.exact, v.finding.expected.unit === 'ratio', lang, v.claim.literal);
      const line = check.report.slice(0, v.claim.location.start).split('\n').length;
      const cellRefs = v.rowsAreCandidates ? [] : v.cells.map((c) => colLetter(c.col) + csvLine(c.row));
      const note =
        v.verdict === 'unresolved'
          ? (v.detail ?? v.headline)
          : v.finding.warnings.includes('in_relation')
            ? relationNote(v.finding.book, lang)
            : [
                precisionNote(v, lang),
                v.finding.warnings.includes('row_converted') ? rowNote(v.finding.book, lang) : '',
                v.finding.warnings.includes('rate_rounding') ? rateNote(v.finding.book, lang) : '',
                v.finding.warnings.includes('own_rounding') ? rangeNote(v.finding.book, v.claim.literal, lang) : '',
                averageNote(v.finding.book, lang),
                v.finding.book && v.verdict === 'mismatch' ? v.detail : '',
              ]
                .filter(Boolean)
                .join(' ');
      // A report checked against itself: why a number it cannot settle has no verdict is the program's own sentence (a
      // figure per head keeps its own, more precise one), never the model's words about tables the reader does not see.
      // A workbook check: a number typed into its cell, with nothing in the workbook to work it out, is a figure of the
      // workbook itself, said so by the program with the other words of its row.
      const entered = check.own ? undefined : enteredKind(check, v.claim, v.finding);
      const outside = check.own ? outsideKind(check.report, v.claim, v.finding) : entered;
      if (outside) {
        const why = entered
          ? enteredNote(rowWords(check.report, v.claim.location.start), lang)
          : v.finding.reason_code === 'book_per_capita'
            ? note
            : outsideNote(outside, lang);
        return {
          ...v,
          headline: why,
          detail: null,
          outside,
          index,
          short: entered ? enteredShort(lang) : outsideShort(outside, lang),
          note: why,
          formulaText,
          line,
          cellRefs,
        };
      }
      return { ...v, index, short: shortTitle(v, lang), note, formulaText, line, cellRefs };
    });
  const metrics = columns.filter((c) => c.role === 'metric');
  const unitSummary = metrics
    .map((c) =>
      [humanColumn(c.name), unitLabel(c.name, c.unit), `${L(lang, 'scale', '缩放')} ×${c.input_scale ?? '1'}`].filter(Boolean).join(' · '),
    )
    .join('　');
  const time = columns.find((c) => c.role === 'time');
  const periodOrder = time?.order?.length ? time.order.slice(0, 8).join(' → ') + (time.order.length > 8 ? ' …' : '') : null;
  const byId = new Map(items.map((i) => [i.id, i]));
  const differing = conflicts(check.result.claims, check.result.findings)
    .map((c) => c.places.flatMap((x) => byId.get(x.id) ?? []))
    .filter((c) => c.length > 1);
  return { ...view, conflicts: differing, items, metricCol: (_r, c) => (metricCols.has(c) ? colLetter(c) : ''), unitSummary, periodOrder };
}

/** Claims whose calculation used a given data cell. */
export function claimsUsingCell(model: Model, row: number, col: number): Item[] {
  return model.items.filter((i) => !i.rowsAreCandidates && i.cells.some((c) => c.row === row && c.col === col));
}
