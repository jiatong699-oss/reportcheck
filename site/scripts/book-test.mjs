// Checks how a whole workbook is read (site/src/lib/book.ts): the report sheet, the tables without titles, totals and
// notes, and a second table further down a sheet; and how a calculation is written out (booktext.ts). No network.
//   node --experimental-strip-types --no-warnings site/scripts/book-test.mjs
import { isTotal, oneWorkbook, readBook, readsAsReport, reportSheetOf, restating, sameFile, sheetText, skippedText, tablesOf, WHOLE } from '../src/lib/book.ts';
import { bookFormula, bookReason, gapText, termText } from '../src/lib/booktext.ts';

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
same(
  'a sheet of numbers without column names is kept, columns named by position',
  tablesOf({ name: '附表', rows: [['附表：小额收入'], ['补差', '86.40'], ['', '12.5'], ['3.10', '7.25']] }),
  [{ name: '附表', headers: ['#1', '#2'], rows: [['补差', '86.40'], ['', '12.5'], ['3.10', '7.25']] }],
);
same('a sheet with no numbers still gives no table', tablesOf({ name: '说明', rows: [['说明'], ['只有文字']] }), []);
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

// A detail table with a note or two between its rows is data, not a report; sheets left out say why.
const detail = {
  name: '退款明细',
  rows: [
    ['单号', '类型', '金额'],
    ...Array.from({ length: 10 }, (_, i) => [`R-${i}`, '退款', `-${i + 1}.50`]),
    ['以下为补录'],
    ['R-90', '退款', '-3.00'],
    ['备注：已核对'],
    ['R-91', '退款', '-2.00'],
  ],
};
check('a detail table with notes between rows is not a report', !readsAsReport(detail) && readsAsReport(overview));
const book2 = readBook([overview, detail, { name: '无票', rows: [['单号', '金额']] }, { name: '空', rows: [] }, { ...overview, name: '年度说明' }], 0);
same('the detail table is data', book2.tables.map((t) => [t.name, t.rows.length]), [['退款明细', 14]]);
same(
  'every sheet left out says why',
  book2.skipped,
  [
    { sheet: '无票', why: 'header_only' },
    { sheet: '空', why: 'empty' },
    { sheet: '年度说明', why: 'reads_as_report' },
  ],
);
same(
  'and in words',
  skippedText(book2.skipped, 'zh'),
  '另有 3 张工作表没有当作数据：「无票」（只有表头，没有数据行）、「空」（空表）、「年度说明」（像说明或汇总，不当作数据）。',
);

// One workbook as both the report and the data: which sheet is the report, and when the page shows one card.
same('the report sheet of a workbook used as both', [reportSheetOf(sheets), reportSheetOf(sheets, 2), reportSheetOf([repairs, stock])], [1, 2, 0]);
same('the report sheet is never also data', readBook(sheets, 1).tables.map((x) => x.name).includes('年度总览'), false);
const picked = { name: '台账.xlsx', size: 2048, lastModified: 1 };
same(
  'the same file picked twice is recognised',
  [sameFile(picked, { ...picked }), sameFile(picked, { ...picked, lastModified: 2 }), sameFile(picked, undefined)],
  [true, false, false],
);
same(
  'one card only for a workbook that is report and data',
  [
    oneWorkbook({ csvSource: { kind: 'xlsx', sheet: WHOLE }, reportSheet: 1 }),
    oneWorkbook({ csvSource: { kind: 'xlsx', sheet: WHOLE } }),
    oneWorkbook({ csvSource: { kind: 'xlsx', sheet: 0 }, reportSheet: 1 }),
    oneWorkbook({ csvSource: { kind: 'text' }, reportSheet: 1 }),
  ],
  [true, false, false, false],
);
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
same(
  'a converted reading shows the rate it used',
  bookFormula({ add: [term(3640)], divide_by: [], convert: { figure: '5.6875', by: 'divide' } }, n(640), false, 'zh'),
  '3,640 ÷ 5.6875 = 640',
);
same(
  'and a converted total of several tables',
  bookFormula({ add: [term(100), term(250)], divide_by: [], convert: { figure: '7.12', by: 'multiply' } }, n(2492), false, 'en'),
  '(100 + 250) × 7.12 = 2,492',
);
same(
  'a minus term of a negative amount reads as what it adds, without a double minus',
  bookFormula({ add: [term(-50), term(-30, { sign: 'minus' }), term(20, { sign: 'minus' })], divide_by: [] }, n(-40), false, 'zh'),
  '−50 + 30 − 20 = −40',
);
const cell = (r, num, den = 1, table = '收入') => ({ table, row: r, column: '金额', value: n(num, den) });
same(
  'a difference that may come from a row left out',
  gapText({ difference: n(29, 4), opposite_sign: false, found: [{ side: 'missing', rows: [cell(2, 29, 4)] }] }, 'zh'),
  '报告比这种算法多 7.25。差额可能来自「收入」第 3 行「金额」7.25（这种算法没算进去）。',
);
same(
  'several candidates are all listed, none chosen',
  gapText(
    {
      difference: n(-1035, 100),
      opposite_sign: true,
      found: [
        { side: 'extra', rows: [cell(2, 7), cell(3, 335, 100)] },
        { side: 'cell', rows: [cell(0, 1035, 100, '小额')] },
      ],
      more: true,
    },
    'zh',
  ),
  '正负号相反。按绝对值，报告比这种算法少 10.35。差额可能来自以下几处之一：「收入」第 3 行「金额」7与「收入」第 4 行「金额」3.35之和（这种算法算进去了）；「小额」第 1 行「金额」10.35；还有其他组合。',
);
same(
  'and when nothing in the workbook explains it',
  gapText({ difference: n(12), opposite_sign: false, found: [] }, 'en'),
  'The report is 12 more than this reading. No cell, and no two rows of one column, in any table equal the difference.',
);
check(
  'a converted number slightly off says so and where',
  bookReason('book_rate_close', { convert: { figure: '5.6875', by: 'divide' }, gap: { difference: n(3, 10), opposite_sign: false, found: [] } }, 'zh')
    ?.detail === '报告比这种算法多 0.3。所有数据表里都没有等于这个差额的单元格，也没有两行加起来等于它。',
);
same(
  'a number without a calculation says where the tables hold it',
  bookReason('book_missing', { missing: '表里没有这一项。', places: [cell(4, 86), cell(0, 86, 1, '补差')] }, 'zh')?.detail,
  '表里没有这一项。 这个数在表里出现在：「收入」第 5 行「金额」86；「补差」第 1 行「金额」86。',
);

same(
  'a unit of thousands is named, with the direction',
  bookReason('book_unit', { unit: { factor: 1000, times: 'divided' } }, 'zh')?.headline,
  '按数据算出的数除以 1,000 正好等于报告数字：报告可能是以千为单位写的，所以不下结论。',
);
same(
  'rounding row by row is named, with the value it gives',
  bookReason('book_rounding', { rounding: { value: n(3) } }, 'zh')?.short,
  '舍入方式不同',
);

// A workbook of published tables keeps values, not formulas (made-up): the summary is the short sheet whose figures
// are written again in two or more of the other sheets. Picked only when no sheet reads as a summary.
const yearsR = ['2021-22', '2022-23', '2023-24'];
const regionR = (name, base) => ({
  name,
  rows: [['£ million', '', '', ''], ['Service', ...yearsR], ...['Health', 'Education', 'Transport', 'Housing', 'Defence'].map((s, i) => [s, ...yearsR.map((_, y) => (base + 101.3 * i + 37.7 * y).toFixed(1))]), ['Total', ...yearsR.map((_, y) => (5 * base + 1013 + 188.5 * y).toFixed(1))]],
});
const northR = regionR('A.2', 1204.5);
const southR = regionR('A.3', 2310.9);
const overallR = {
  name: 'A.1',
  rows: [['£ million', '', '', ''], ['Region', ...yearsR], ['North', ...northR.rows.at(-1).slice(1)], ['South', ...southR.rows.at(-1).slice(1)], ...northR.rows.slice(2, 6).map((r) => ['North ' + r[0], ...r.slice(1)]), ...southR.rows.slice(2, 4).map((r) => ['South ' + r[0], ...r.slice(1)])],
};
const otherR = { name: 'A.4', rows: [['Item', ...yearsR], ['Pay', '512.3', '530.8', '547.1'], ['Pensions', '210.4', '219.9', '228.0']] };
same('restated: the sheet that repeats the others is the summary', restating([northR, overallR, southR, otherR]), 1);
same('restated: readBook takes it as the report', readBook([northR, overallR, southR, otherR]).reports, [1]);
same('restated: copies of one sheet only are not a summary', restating([northR, { ...northR, name: 'A.2 (copy)' }, otherR]), null);
same('restated: unrelated tables have none', restating([northR, southR, otherR]), null);
const writtenR = { name: '汇总', rows: [['项目', '金额'], ['合计', '100.5']] };
same('restated: a sheet that reads as a summary comes first', readBook([northR, overallR, southR, writtenR]).reports, [3]);

// A published table states its title and unit above the column names (made-up); the table keeps them for the model.
const titled = { name: 'T3', rows: [['Table 3 Spending by service, 2023-24 to 2024-25'], ['Official statistics'], ['£ billion'], ['', '2023-24', '2024-25'], ['4. Housing', '201.3', '210.8'], ['Total(5)', '376.9', '395.3']] };
same('a table keeps its title and unit lines', tablesOf(titled).map((t) => t.title), [['Table 3 Spending by service, 2023-24 to 2024-25', 'Official statistics', '£ billion']]);

// A number the report says comes from outside the workbook: the reason says so, not that the report lacks it.
check(
  'a number from outside the workbook is said to need that source',
  bookReason('book_external', { outside: true, missing: 'x' }, 'zh')?.headline.includes('工作簿以外') &&
    bookReason('book_external', { missing: 'x' }, 'zh')?.headline.includes('报告以外'),
);

const ok = results.every(Boolean);
console.log(ok ? 'BOOK_TEST_OK' : 'BOOK_TEST_FAIL', results.length);
process.exit(ok ? 0 : 1);
