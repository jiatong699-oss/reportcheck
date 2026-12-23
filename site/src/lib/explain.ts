// Turns engine findings into plain-language view models. Display only: every verdict and number comes from the engine.
import type { Check, Claim, Column, Finding, Ref, Resolution, Verdict } from '../types';
import type { Lang } from '../i18n';
import { parseCsv, type Table } from './csv';
import { bookReason } from './booktext';
import { decimalsOf, formatInUnit, formatRaw, inWritten, writtenLiteral, writtenUnit } from './num';

export type Cell = { row: number; col: number };

export type ClaimView = {
  id: string;
  index: number;
  claim: Claim;
  finding: Finding;
  verdict: Verdict;
  title: string;
  label: string;
  scope: string;
  metricName: string | null;
  reported: string;
  computed: string | null;
  computedNote: string | null;
  headline: string;
  detail: string | null;
  conclusion: string;
  formula: string | null;
  formulaCaption: string | null;
  steps: { label: string; value: string }[];
  rows: number[];
  rowsAreCandidates: boolean;
  cells: Cell[];
  tableCols: number[];
};

export type CheckView = { check: Check; table: Table; claims: ClaimView[]; columns: Column[] };

const L = (lang: Lang, en: string, zh: string) => (lang === 'zh' ? zh : en);
const val = (r: Ref | undefined) => (r ? r.equals.replace(/^val:/, '') : '');

export function humanColumn(name: string): string {
  return name.replace(/_(usd|aud|eur|gbp|cad|nzd|sgd|hkd)$/i, '').replace(/_/g, ' ');
}

function columnById(cols: Column[], id?: string) {
  return cols.find((c) => c.column_id === id);
}

function scopeOf(res: Resolution | null | undefined): string {
  if (!res) return '';
  const parts = (res.filters ?? []).map(val);
  if (res.parts?.length) parts.push(res.parts.map(val).join(' + ') + (res.total ? ` / ${val(res.total)}` : ''));
  if (res.period) parts.push(val(res.period));
  if (res.base && res.end) parts.push(`${val(res.base)} → ${val(res.end)}`);
  return parts.join(' · ');
}

function rowsMatching(table: Table, cols: Column[], refs: Ref[]): number[] {
  const idx = refs.map((r) => ({ i: table.headers.indexOf(columnById(cols, r.column)?.name ?? ''), v: val(r) }));
  if (idx.some((x) => x.i < 0)) return [];
  return table.rows.map((row, n) => (idx.every((x) => row[x.i] === x.v) ? n : -1)).filter((n) => n >= 0);
}

function reasonText(lang: Lang, f: Finding, claim: Claim, cols: Column[], table: Table): { headline: string; detail: string | null } {
  const code = f.reason_code;
  const book = bookReason(code, f.book, lang);
  if (book) return book;
  if (code === 'mapping_ambiguous') {
    const slot = f.missing_slots?.[0];
    if (slot === 'entity') {
      const known = new Set((f.resolution?.filters ?? []).map((r) => r.column));
      const ent = cols.find((c) => c.role === 'entity' && !known.has(c.column_id));
      const i = ent ? table.headers.indexOf(ent.name) : -1;
      const values = i >= 0 ? [...new Set(table.rows.map((r) => r[i]))].slice(0, 4) : [];
      const name = ent ? humanColumn(ent.name) : L(lang, 'group', '分组');
      return {
        headline: L(lang, `The sentence doesn't say which ${name} it means.`, `这句话没有说明指的是哪个${name}。`),
        detail: values.length
          ? L(lang, `It could be ${values.join(', ')} or a total.`, `可能是 ${values.join('、')}，也可能是合计。`)
          : null,
      };
    }
    if (slot === 'period')
      return { headline: L(lang, "It isn't clear which periods are being compared.", '看不出比较的是哪两个时期。'), detail: null };
    if (slot === 'metric')
      return {
        headline: L(lang, "It isn't clear which column this number describes.", '看不出这个数字对应表格里的哪一列。'),
        detail: null,
      };
    return { headline: L(lang, "It isn't clear what this number refers to.", '看不出这个数字指的是什么。'), detail: null };
  }
  const map: Record<string, [string, string]> = {
    pp_or_relative_ambiguous: [
      `For a rate, “${claim.literal}” could mean percentage points or a relative change; the report doesn't say which.`,
      `对于比率，“${claim.literal}”既可能是百分点，也可能是相对变化，报告里没有写明。`,
    ],
    unit_scale_unknown: ["The column's unit or scale hasn't been confirmed.", '这一列的单位或倍数还没有确认。'],
    empty_selection: ['No row in the data matches this description.', '数据里没有符合这个描述的行。'],
    missing_value: ['The cell this needs is empty in the data.', '需要用到的单元格在数据里是空的。'],
    non_unique_selection: ['Several rows match this description, so the value is not unique.', '有多行符合这个描述，取值不唯一。'],
    zero_base: ['Growth from a starting value of zero is not defined.', '起始值为 0，增长率没有定义。'],
    negative_base: ['Growth from a negative starting value is ambiguous.', '起始值为负数，增长率有歧义。'],
    report_rate_unit_unknown: [
      'The number has no “%” or “percentage points”, so its meaning is unclear.',
      '这个数字没有写“%”或“百分点”，含义不清楚。',
    ],
    ambiguous_numeric_scale: [
      'The scale word (k, million…) does not fit this kind of column.',
      '数量级词（k、million 等）和这一列的类型不匹配。',
    ],
    unsupported_source_uncertainty: ['The source values carry an uncertainty range.', '源数据带有不确定度范围。'],
    ambiguous_precision: [
      'The number in the report looks rounded, and it does not say to what precision.',
      '报告里的数字像是取整后的约数，没有写明精确到哪一位。',
    ],
    run_time_limit: ['This one took too long to check.', '这一项核对用时过长。'],
    duplicate_source_reference: ['The start and end point to the same row.', '起点和终点指向了同一行。'],
  };
  if (map[code]) return { headline: L(lang, ...map[code]), detail: null };
  if (code.startsWith('unsupported') || claim.parse_reason) {
    return {
      headline: L(lang, 'This kind of statement is outside what the program checks.', '这类说法不在程序能核验的范围内。'),
      detail: null,
    };
  }
  return { headline: L(lang, 'The program could not check this statement.', '程序没能核验这条说法。'), detail: null };
}

export function buildView(check: Check, lang: Lang): CheckView {
  const table = parseCsv(check.csv);
  const cols = check.contract.columns;
  const byClaim = new Map(check.result.findings.map((f) => [f.claim_id, f]));
  const claims = check.result.claims.map((claim, index): ClaimView => {
    const f = byClaim.get(claim.claim_id)!;
    const res = f.resolution ?? undefined;
    const metric = columnById(cols, res?.metric);
    const metricName = metric ? humanColumn(metric.name) : null;
    const scope = scopeOf(res);
    const op = res?.operation;
    const refDp = decimalsOf(claim.literal);
    const dir = claim.direction;

    // Values
    let computed: string | null = null;
    let computedNote: string | null = null;
    if (f.expected && (f.verdict === 'match' || f.verdict === 'mismatch')) {
      const e = f.expected.exact;
      const negative = e.numerator.startsWith('-');
      const showAbs =
        !!dir && (op === 'diff' || op === 'pct_change' || f.book?.kind === 'change') && !f.reported?.exact.numerator.startsWith('-');
      const shown = showAbs && negative ? { ...e, numerator: e.numerator.slice(1) } : e;
      // A workbook number written in 亿元 or 万人 is shown in that unit, not in bare yuan or people.
      computed =
        f.book && f.expected.unit !== 'ratio' && writtenUnit(claim.literal).factor > 1n
          ? inWritten(shown, claim.literal)
          : formatInUnit(shown, f.expected.unit, f.expected.quantity_kind, refDp);
      if (showAbs) {
        computedNote = negative ? L(lang, 'decrease', '下降') : L(lang, 'increase', '上升');
      }
    }

    // Titles
    const opWord: Record<string, [string, string]> = {
      pct_change: dir === 'decrease' ? ['decline', '降幅'] : ['growth', '增长率'],
      diff: ['change', '变化量'],
      value: ['value', '数值'],
      sum: ['total', '合计'],
      share: ['share', '占比'],
    };
    const ow = op ? L(lang, ...opWord[op]) : L(lang, 'figure', '数字');
    const title = L(
      lang,
      `Reported ${op === 'pct_change' ? (dir === 'decrease' ? 'decline' : 'growth') : op === 'diff' ? 'change' : op === 'sum' ? 'total' : op === 'share' ? 'share' : 'value'}`,
      `报告中的${op ? opWord[op][1] : '数字'}`,
    );
    const label = metricName
      ? L(
          lang,
          `${scope ? scope.split(' · ')[0] + ' ' : ''}${metricName} ${ow}: ${claim.literal}`,
          `${scope ? scope.split(' · ')[0] + ' ' : ''}${metricName}${ow}：${claim.literal}`,
        )
      : `${claim.literal}`;

    // Rows & cells
    const metricCol = metric ? table.headers.indexOf(metric.name) : -1;
    const sel = f.steps.filter((s) => s.op === 'select' && s.row_id);
    let rows = sel.map((s) => Number(s.row_id!.split(':')[1]) - 1);
    let rowsAreCandidates = false;
    if (!rows.length && res) {
      const refs = [...(res.filters ?? [])];
      if (res.base && res.end) {
        const a = rowsMatching(table, cols, [...refs, res.base]);
        const b = rowsMatching(table, cols, [...refs, res.end]);
        rows = [...a, ...b];
      } else rows = rowsMatching(table, cols, refs);
      rows = rows.slice(0, 8);
      rowsAreCandidates = rows.length > 0;
    }
    const cells = metricCol >= 0 ? rows.map((row) => ({ row, col: metricCol })) : [];
    const keyCols = cols
      .filter((c) => c.role === 'entity' || c.role === 'time')
      .map((c) => table.headers.indexOf(c.name))
      .filter((i) => i >= 0);
    const tableCols = metricCol >= 0 ? [...keyCols, metricCol] : table.headers.map((_, i) => i);

    // Formula & steps
    let formula: string | null = null;
    let formulaCaption: string | null = null;
    const steps: { label: string; value: string }[] = [];
    const vals = sel.map((s) => formatInUnit(s.exact!, s.unit, 'value', 0));
    if (f.expected && sel.length) {
      const signedResult = formatInUnit(f.expected.exact, f.expected.unit, f.expected.quantity_kind, refDp);
      sel.forEach((s, i) => {
        const row = Number(s.row_id!.split(':')[1]) - 1;
        const keys = keyCols.map((k) => table.rows[row]?.[k]).join(' · ');
        steps.push({
          label: L(
            lang,
            `${keys} — row ${row + 1}, raw “${formatRaw(s.raw ?? '')}”`,
            `${keys} — 第 ${row + 1} 行，原始值 “${formatRaw(s.raw ?? '')}”`,
          ),
          value: vals[i],
        });
      });
      if (op === 'value') {
        formula = `${metricName} (${scope}) = ${vals[0]}`;
        formulaCaption = L(lang, 'Value read directly from the data', '直接读取数据中的值');
      } else if (op === 'diff') {
        formula = `${vals[1]} − ${vals[0]} = ${signedResult}`;
        formulaCaption = L(
          lang,
          `Difference from ${val(res?.base)} to ${val(res?.end)}`,
          `从 ${val(res?.base)} 到 ${val(res?.end)} 的差值`,
        );
        steps.push({ label: L(lang, 'End minus start', '终值减起始值'), value: signedResult });
      } else if (op === 'pct_change') {
        formula = `(${vals[1]} − ${vals[0]}) / ${vals[0]} = ${signedResult}`;
        formulaCaption = L(
          lang,
          `Percentage change from ${val(res?.base)} to ${val(res?.end)}`,
          `从 ${val(res?.base)} 到 ${val(res?.end)} 的百分比变化`,
        );
        steps.push({ label: L(lang, 'Change divided by the start value', '变化量除以起始值'), value: signedResult });
      } else if (op === 'sum') {
        formula = `${vals.join(' + ')} = ${signedResult}`;
        formulaCaption = L(lang, `Total of ${(res?.parts ?? []).map(val).join(', ')}`, `${(res?.parts ?? []).map(val).join('、')} 的合计`);
        steps.push({ label: L(lang, 'Sum', '相加'), value: signedResult });
      } else if (op === 'share') {
        const partVals = vals.slice(0, -1);
        const top = partVals.length > 1 ? `(${partVals.join(' + ')})` : partVals[0];
        formula = `${top} / ${vals[vals.length - 1]} = ${signedResult}`;
        formulaCaption = L(lang, `Share of ${val(res?.total)}`, `占 ${val(res?.total)} 的比例`);
        steps.push({ label: L(lang, 'Parts divided by the total', '部分除以总数'), value: signedResult });
      }
      const scaleNote = metric?.input_scale && metric.input_scale !== '1' ? metric.input_scale : null;
      if (scaleNote) steps.push({ label: L(lang, 'Column scale applied to raw values', '原始值已乘以列倍数'), value: `× ${scaleNote}` });
    }

    // Headline / detail / conclusion
    let headline: string;
    let detail: string | null = null;
    let conclusion: string;
    const subject = [scope.split(' · ')[0], metricName].filter(Boolean).join(' ');
    if (f.verdict === 'mismatch') {
      if (f.reason_code === 'direction_differs') {
        headline = L(
          lang,
          `The report says it ${dir === 'decrease' ? 'decreased' : 'increased'}; the data shows the opposite.`,
          `报告说是${dir === 'decrease' ? '下降' : '上升'}，数据显示的方向相反。`,
        );
      } else if (f.reason_code === 'unit_incompatible') {
        headline = L(
          lang,
          `The unit in the report doesn't fit this column (${metric?.unit ?? '?'}).`,
          `报告里的单位和这一列（${metric?.unit ?? '?'}）不一致。`,
        );
      } else if (f.reason_code === 'sign_differs') {
        headline = L(
          lang,
          `The sign differs: the report says ${claim.literal}, the data gives ${computed}. The amounts are the same.`,
          `正负号不同：报告写的是 ${claim.literal}，数据算出来是 ${computed}，数值本身相同。`,
        );
      } else {
        headline = L(
          lang,
          `The report says ${claim.literal}. The data gives ${computed}.`,
          `报告写的是 ${claim.literal}，数据算出来是 ${computed}。`,
        );
      }
      const hint = f.attribution?.find((a) => a.kind !== 'no_explanation');
      detail = f.book
        ? L(lang, 'Two separate readings gave the same calculated value.', '分开判断了两次，算出的结果相同。')
        : hint
          ? L(lang, 'A nearby alternative (another row, period or operation) would match.', '换一个相邻的行、时期或运算就能对上。')
          : L(lang, 'No nearby row, period or operation explains the difference.', '相邻的行、时期和运算都解释不了这个差异。');
      const how =
        op === 'pct_change' || op === 'diff'
          ? L(
              lang,
              `${subject} ${computedNote === 'decrease' || computedNote === '下降' ? 'fell' : 'rose'} by ${computed} from ${val(res?.base)} to ${val(res?.end)}, not ${claim.literal}.`,
              `${subject}从 ${val(res?.base)} 到 ${val(res?.end)} ${computedNote === '下降' ? '下降' : '上升'}了 ${computed}，而不是 ${claim.literal}。`,
            )
          : L(
              lang,
              `${subject} is ${computed} for ${scope}, not ${claim.literal}.`,
              `${scope} 的${metricName}是 ${computed}，而不是 ${claim.literal}。`,
            );
      conclusion = L(lang, 'The claim is incorrect. ', '这条说法不正确。') + how;
    } else if (f.verdict === 'match') {
      headline = L(lang, `The report says ${claim.literal}, and the data agrees.`, `报告写的是 ${claim.literal}，与数据一致。`);
      if (f.warnings.includes('midpoint_rounding_convention')) {
        detail = L(
          lang,
          `The exact value sits halfway between two roundings. ${claim.literal} is correct under half-up rounding, but half-even rounding would give a different last digit.`,
          `精确值正好落在两种舍入的中间。按四舍五入 ${claim.literal} 是对的，按银行家舍入最后一位会不同。`,
        );
      } else if (computed?.startsWith('≈') || (computed && computed.replace(/[^0-9.]/g, '') !== claim.literal.replace(/[^0-9.]/g, ''))) {
        detail = L(
          lang,
          `${computed} rounds to ${claim.literal} at the precision the report uses.`,
          `${computed} 按报告使用的精度舍入后就是 ${claim.literal}。`,
        );
      }
      conclusion = L(lang, 'The claim is supported by the source data.', '这条说法有源数据支持。');
    } else {
      const r = reasonText(lang, f, claim, cols, table);
      headline = r.headline;
      detail = r.detail;
      conclusion = L(lang, 'Needs a person to decide. ', '需要人来判断。') + r.headline;
    }

    return {
      id: claim.claim_id,
      index,
      claim,
      finding: f,
      verdict: f.verdict,
      title,
      label,
      scope,
      metricName,
      reported: writtenLiteral(check.report, claim.literal, claim.location.end),
      computed,
      computedNote,
      headline,
      detail,
      conclusion,
      formula,
      formulaCaption,
      steps,
      rows,
      rowsAreCandidates,
      cells,
      tableCols,
    };
  });
  return { check, table, claims, columns: cols };
}

export function counts(claims: { verdict: Verdict }[]) {
  const c = { match: 0, mismatch: 0, unresolved: 0 };
  for (const x of claims) c[x.verdict]++;
  return c;
}
