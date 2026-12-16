// Every way a real user's workbook went wrong in the browser code, kept as a case that must keep passing; the deploy
// script and CI run it with the other checks. tests/test_regressions.py holds the cases in the engine. Made-up data.
//   node --experimental-strip-types --no-warnings site/scripts/regression-test.mjs
import { byRoles, defaultRoles, oneWorkbook, readsAsReport, reviewPlan, sameFile, skippedText, tablesOf, WHOLE, BOOK_CAP } from '../src/lib/book.ts';
import { bookFormula, subtotalText } from '../src/lib/booktext.ts';
import { stepText } from '../src/lib/steps.ts';
import { withoutNoise, xlsxSheets } from '../src/lib/xlsx.ts';
import { workbook } from '../src/lib/xlsxwrite.ts';

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  if (!ok) console.log('FAIL', name, detail);
};
const same = (name, a, b) => check(name, JSON.stringify(a) === JSON.stringify(b), JSON.stringify(a));
const n = (x, d = 1) => ({ numerator: String(x), denominator: String(d) });

// ---- round 2: a formula result saved with binary noise read as 7310.05999999998, then called a mismatch
const [noisy] = await xlsxSheets(workbook([{ name: '汇总表', rows: [['项目', '金额'], ['收入合计', '7310.059999999979']] }]));
same('r2: a formula result reads as the number meant', noisy.rows[1][1], '7310.06');
same('r2: text saved by the older reader is cleaned when a check is redone', withoutNoise('收入\t7310.05999999998\t-912.380000000015'), '收入\t7310.06\t-912.38');

// ---- round 2: one workbook picked as both report and data showed two cards
same(
  'r2: the same file twice is one workbook, shown as one card',
  [sameFile({ name: 'a.xlsx', size: 9, lastModified: 1 }, { name: 'a.xlsx', size: 9, lastModified: 1 }), oneWorkbook({ csvSource: { kind: 'xlsx', sheet: WHOLE }, reportSheet: 0 })],
  [true, true],
);

// ---- round 2: "0 data tables" for a lookup that failed
same('r2: a failed lookup never shows a count', stepText((en, zh) => zh, (id) => id, 3, { action: 'tables' }, { ok: false, error: 'reading_limit_reached_answer_now' }), '尝试查看数据表');

// ---- round 2: a sheet of bare numbers, no column names, was dropped
same(
  'r2: a sheet of bare numbers is kept as a table',
  tablesOf({ name: '附表', rows: [['补差', '86.40'], ['调整', '12.10']] }).map((t) => [t.name, t.headers, t.rows.length]),
  [['附表', ['#1', '#2'], 2]],
);

// ---- round 3: detail sheets with a few note lines were taken for reports and left out ("其余 3 张表")
const detail = {
  name: '转款',
  rows: [['转款明细'], ['日期', '去向', '金额'], ['2026-11-05', '银行', '-300.00'], ['2026-11-12', '银行', '-250.50'], ['以下为月末'], ['2026-11-28', '银行', '-410.25'], ['备注：已到账'], ['2026-11-30', '银行', '-12.00']],
};
const summary = { name: '汇总表', rows: [['十一月汇总'], ['一、收入'], ['订单', '120.00'], ['退款', '-17.50'], ['二、费用'], ['平台费用', '-36.40'], ['三、转款'], ['转款', '-972.75']] };
const empty = { name: '无票', rows: [['单号', '金额']] };
check('r3: a detail sheet with notes is not a report', !readsAsReport(detail) && readsAsReport(summary));
const roles = defaultRoles([summary, detail, empty]);
same('r3: roles by the program', roles, ['summary', 'data', 'skip']);
same(
  'r3: every sheet left out is named with its reason',
  skippedText(byRoles([summary, detail, empty], roles).skipped, 'zh'),
  '另有 1 张工作表没有当作数据：「无票」（只有表头，没有数据行）。',
);

// ---- round 3: "−−50 − −30" in a formula, for a minus term of a negative amount
same(
  'r3: a minus term of a negative amount reads without a double minus',
  bookFormula({ add: [{ sign: 'minus', table: 'T', function: 'sum', column: 'x', filters: [], rows: [0], value: n(-30) }, { sign: 'minus', table: 'T', function: 'sum', column: 'y', filters: [], rows: [0], value: n(-6) }], divide_by: [] }, n(36), false, 'zh'),
  '30 + 6 = 36',
);

// ---- full review: every summary sheet, a cap on the numbers, total rows checked by the program
const two = byRoles([summary, detail, { ...summary, name: '年度说明' }], ['summary', 'data', 'summary']);
check('review: several summary sheets are one report, each under its name', two.text.startsWith('【汇总表】') && two.text.includes('【年度说明】'));
const plan = reviewPlan(Array.from({ length: 60 }, (_, i) => `项目${'甲乙丙'[i % 3]}\t${i + 1}.50`).join('\n'), [], []);
same('review: the numbers checked are capped and the cost estimated', [plan.numbers, plan.checked, plan.calls > 0, plan.dollars > 0], [60, BOOK_CAP, true, true]);
const withTotals = tablesOf({ name: '销售', rows: [['品名', '数量', '金额'], ['甲', '1', '10.00'], ['乙', '2', '5.50'], ['小计', '3', '15.50'], ['丙', '1', '4.00'], ['合计', '4', '19.50']] });
same(
  'review: total rows are kept with the rows they close, never as data',
  [withTotals[0].rows.length, withTotals[0].totals.map((t) => [t.label, t.from, t.to])],
  [3, [['小计', 0, 2], ['合计', 2, 3]]],
);
same(
  'review: a total row that does not add up says so',
  subtotalText({ table: '销售', label: '小计', column: '金额', reported: '16.00', computed: n(31, 2), from: 0, to: 2, verdict: 'mismatch', reason_code: 'value_differs' }, 'zh'),
  '「销售」小计（第 1–2 行）「金额」16.00：上面各行加起来是 15.5。',
);

const ok = results.every(Boolean);
console.log(ok ? 'REGRESSION_TEST_OK' : 'REGRESSION_TEST_FAIL', results.length);
process.exit(ok ? 0 : 1);
