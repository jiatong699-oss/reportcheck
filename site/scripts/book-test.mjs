// Checks how a whole workbook is read (site/src/lib/book.ts): the report sheet, the tables without titles, totals and
// notes, and a second table further down a sheet; and how a calculation is written out (booktext.ts). No network.
//   node --experimental-strip-types --no-warnings site/scripts/book-test.mjs
import { isTotal, readBook, readsAsReport, sheetText, tablesOf } from '../src/lib/book.ts';
import { bookFormula, bookReason, termText } from '../src/lib/booktext.ts';

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  if (!ok) console.log('FAIL', name, detail);
};
const same = (name, a, b) => check(name, JSON.stringify(a) === JSON.stringify(b), JSON.stringify(a));

const overview = {
  name: '年度总览',
  rows: [
    ['年度总览：这一年修了多少单', '', '', ''],
    ['一、维修 120 单', '', '', ''],
    ['情况', '数量', '说明', '备注'],
    ['付费', '80', '已完成', ''],
    ['维修合计', '120', '付费 80 + 保修 40', ''],
    ['二、退货 30 箱', '', '', ''],
    ['情况', '数量', '说明', '备注'],
    ['转售', '21', '', '占退货 70%'],
    ['三、费用', '', '', ''],
    ['维修收入', '3640', '本年实收', ''],
  ],
};
const repairs = {
  name: '维修明细',
  rows: [
    ['单号', '日期', '结果'],
    ['R-1', '2026-01-02', '付费'],
    ['R-2', '2026-01-03', '保修'],
  ],
};
const stock = {
  name: '库存变动',
  rows: [
    ['库存变动（按配件）', '', '', ''],
    ['配件', '仓库', '入库', '出库'],
    ['齿轮', '甲', '5', '3'],
    ['皮带', '乙', '4', '4'],
    ['合计', '', '9', '7'],
    ['按原因汇总', '', '', ''],
    ['原因', '', '入库', '出库'],
    ['采购', '', '9', '0'],
    ['维修领用', '', '0', '7'],
    ['合计', '', '9', '7'],
    ['注：只含本年数据', '', '', ''],
  ],
};

const tables = tablesOf(stock);
same(
  'two tables in one sheet, without totals and notes',
  tables.map((t) => [t.name, t.headers, t.rows]),
  [
    [
      '库存变动',
      ['配件', '仓库', '入库', '出库'],
      [
        ['齿轮', '甲', '5', '3'],
        ['皮带', '乙', '4', '4'],
      ],
    ],
    [
      '库存变动 (2)',
      ['原因', '入库', '出库'],
      [
        ['采购', '9', '0'],
        ['维修领用', '0', '7'],
      ],
    ],
  ],
);
same(
  'a plain table stays whole',
  tablesOf(repairs).map((t) => t.rows.length),
  [2],
);
const gaps = {
  name: '缺数',
  rows: [
    ['SKU', '站点', '数量'],
    ['a1', 'US', '3'],
    ['a2', '', ''],
    ['a3', 'CA', '5'],
  ],
};
same(
  'a row with only its name is data when no new table follows',
  tablesOf(gaps).map((t) => t.rows.length),
  [3],
);
check(
  'total rows',
  ['合计', '总计：', '退货合计', '移除合计(请求量)', 'Total', 'Grand total', 'Subtotal (US)'].every((x) => isTotal([x, '1'])) &&
    !['Total Energies', '合计单', 'Totalizer', '齿轮'].some((x) => isTotal([x, '1'])),
);
check(
  'a sheet of sections reads as a report, a table does not',
  readsAsReport(overview) && !readsAsReport(repairs) && !readsAsReport(stock),
);

const sheets = [repairs, overview, stock];
const book = readBook(sheets);
same('report sheet and data tables', [book.report, book.tables.map((t) => t.name)], [1, ['维修明细', '库存变动', '库存变动 (2)']]);
const other = readBook(sheets, 0);
same(
  'a chosen report sheet is not data, nor is another report',
  [other.report, other.tables.map((t) => t.name)],
  [0, ['库存变动', '库存变动 (2)']],
);
same('no report sheet', readBook([repairs, stock]).report, null);
const text = sheetText(overview);
check(
  'report text: a paragraph per row',
  text.startsWith('年度总览：这一年修了多少单\n\n一、维修 120 单\n\n情况\t数量\t说明\t备注\n\n付费\t80\t已完成') &&
    text.endsWith('维修收入\t3640\t本年实收\n'),
);

const n = (x, d = 1) => ({ numerator: String(x), denominator: String(d) });
const term = (value, extra = {}) => ({
  sign: 'plus',
  table: 'T',
  function: 'sum',
  column: '数量',
  filters: [],
  rows: [0],
  value: n(value),
  ...extra,
});
same('sum across tables', bookFormula({ add: [term(120), term(30), term(5)], divide_by: [] }, n(155), false, 'zh'), '120 + 30 + 5 = 155');
same('share', bookFormula({ add: [term(1080)], divide_by: [term(1620)] }, n(2, 3), true, 'zh'), '1,080 ÷ 1,620 × 100% ≈ 66.6667%');
same(
  'growth',
  bookFormula({ add: [term(48), term(40, { sign: 'minus' })], divide_by: [term(40)] }, n(1, 5), true, 'en'),
  '(48 − 40) ÷ 40 × 100% = 20%',
);
same(
  'one term is named',
  bookFormula({ add: [term(30, { filters: [{ column: '站点', values: ['US', 'CA'] }] })], divide_by: [] }, n(30), false, 'zh'),
  '数量合计（站点为US 或 CA） = 30',
);
same(
  'rows are counted',
  termText(term(3, { function: 'count', column: '', filters: [{ column: '日期', from: '2026-01-01', to: '2026-01-31' }] }), 'zh'),
  '行数（日期从 2026-01-01 到 2026-01-31）',
);
check(
  'every open number says why',
  ['book_pending', 'book_missing', 'book_unclear', 'book_failed'].every((c) => bookReason(c, undefined, 'zh')?.headline) &&
    bookReason('value_differs', undefined, 'zh') === null,
);
check(
  'a converted number says by which figure of the report',
  bookReason('book_scale', { scale: { factor: '7.12', times: 'times' } }, 'zh')?.headline ===
    '按数据算出的数是报告数字的 7.12 倍，报告里正好写了 7.12，是换算过的数字，所以不下结论。',
);

const ok = results.every(Boolean);
console.log(ok ? 'BOOK_TEST_OK' : 'BOOK_TEST_FAIL', results.length);
process.exit(ok ? 0 : 1);
