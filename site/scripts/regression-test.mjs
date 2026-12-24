// Every way a real user's workbook went wrong in the browser code, kept as a case that must keep passing; the deploy
// script and CI run it with the other checks. tests/test_regressions.py holds the cases in the engine. Made-up data.
//   node --experimental-strip-types --no-warnings site/scripts/regression-test.mjs
import fs from 'node:fs';
import { register } from 'node:module';
import { byRoles, defaultRoles, oneWorkbook, readsAsReport, reviewPlan, sameFile, sheetText, skippedText, tablesOf, typedSpans, WHOLE, BOOK_CAP } from '../src/lib/book.ts';
import { averageNote, bookFormula, bookReason, enteredNote, enteredShort, gapText, outsideNote, outsideShort, rangeNote, relationNote, subtotalText } from '../src/lib/booktext.ts';
import { inWritten, writtenLiteral } from '../src/lib/num.ts';
import { crashes, markFailed, markStopped, tracebackPlaces } from '../src/lib/enginelog.ts';
import { ALONE_ROWS, columnRoles, isCorpus, keepRows, plainSummary, tablesText } from '../src/lib/corpus.ts';
import { comparedIds, enteredKind, nearCut, OWN, outsideKind, ownCounts, ownStart, ownTable, quietIds, related, reportTables, reviewOrder, rowWords, tableIds } from '../src/lib/owntables.ts';
import { CLIPPED, isClipped, pdfPagesToText, printedAddress, printedSite, printedTitle } from '../src/lib/pdftext.ts';
import { CANDIDATES, fetchPage, fillCuts, fillNote, fillPrinted, pageText, SAME_SHARE } from '../src/lib/printed.ts';
import { candidates, searchBody } from '../src/lib/findpage.ts';
import { keptFile, renewedReport, renewedText } from '../src/lib/reread.ts';
import { sheetTables } from '../src/startdata.ts';
import { listedOf, OUTSIDE_KINDS, outsideApart, shownCounts, shownOf, stripCounts } from '../src/views/outside.ts';
import { errorText } from '../src/lib/errors.ts';
import { htmlToText } from '../src/lib/html.ts';
import { noiseOf, readableSpans } from '../src/lib/noise.ts';
import { stepText } from '../src/lib/steps.ts';
import { withoutNoise, xlsxSheets } from '../src/lib/xlsx.ts';
import { workbook, xml, zip } from '../src/lib/xlsxwrite.ts';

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
const plan = reviewPlan(60, []);
same('review: the numbers checked are capped, with no price shown', [plan.numbers, plan.checked, plan.calls > 0, 'dollars' in plan], [60, BOOK_CAP, true, false]);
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

// ---- round 4: a neat summary in two currencies, its numbers formulas that read the other sheets
const ns = 'http://schemas.openxmlformats.org';
/** An .xlsx whose cells may be formulas with their saved result ({ f, v }), as Excel writes them. */
function withFormulas(sheets) {
  const ref = (x, y) => String.fromCharCode(65 + x) + (y + 1);
  const cell = (c, x, y) =>
    c === '' ? '' : typeof c === 'object' ? `<c r="${ref(x, y)}"><f>${xml(c.f)}</f><v>${c.v}</v></c>` : typeof c === 'number' ? `<c r="${ref(x, y)}"><v>${c}</v></c>` : `<c r="${ref(x, y)}" t="inlineStr"><is><t>${xml(c)}</t></is></c>`;
  const files = [
    ['xl/workbook.xml', `<workbook xmlns="${ns}/spreadsheetml/2006/main" xmlns:r="${ns}/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<Relationships xmlns="${ns}/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${ns}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`],
    ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, `<worksheet xmlns="${ns}/spreadsheetml/2006/main"><sheetData>${s.rows.map((r, y) => `<row r="${y + 1}">${r.map((c, x) => cell(c, x, y)).join('')}</row>`).join('')}</sheetData></worksheet>`]),
  ];
  return zip(files.map(([name, text]) => ({ name, data: new TextEncoder().encode(text) })));
}
const detail4 = { name: '明细', rows: [['日期', '类型', '销售CAD', '平台费CAD'], ['2026-11-01', '订单', 500, -70], ['2026-11-02', '订单', 471.97, -72.83]] };
const neat = {
  name: '十一月',
  rows: [
    ['汇率：1 加元 = 4.9 人民币'],
    ['项目', 'CAD', '人民币', '说明'],
    ['订单销售收入', { f: 'SUM(明细!C2:C3)', v: 971.97 }, { f: 'ROUND(B3*4.9,2)', v: 4762.65 }, ''],
    ['平台费用', { f: 'SUM(明细!D2:D3)', v: -142.83 }, { f: 'ROUND(B4*4.9,2)', v: -699.87 }, '多写了 10 的备注'],
  ],
};
const [neatSheet, detailSheet] = await xlsxSheets(withFormulas([neat, detail4]));
check('r4: a neat table whose numbers read other sheets is a summary', readsAsReport(neatSheet) && !readsAsReport(detailSheet), JSON.stringify(neatSheet.linked));
const named = { name: '汇总', rows: [['项目', 'CAD', '人民币'], ['销售', '971.97', '4762.65'], ['费用', '-142.83', '-699.87']] };
check('r4: a neat table named as a summary is one; a detail table is not', readsAsReport(named) && !readsAsReport({ ...named, name: '汇总（明细）' }));
same('r4: the summary goes into the review on its own', defaultRoles([neatSheet, detailSheet]), ['summary', 'data']);
// A detail sheet that looks its prices up in another sheet, row by row, stays data.
const lookups = { name: '订单', rows: [['单号', '单价'], ...Array.from({ length: 45 }, (_, i) => [`D-${i}`, { f: `VLOOKUP(A${i + 2},价目!A:B,2,0)`, v: 3 + i }])] };
const [lookupSheet] = await xlsxSheets(withFormulas([lookups]));
check('r4: a long sheet of lookups is data', !readsAsReport(lookupSheet));

// The stated rate and a note at the end of a row are not numbers to check; the rate is still hidden from the model.
const text4 = sheetText(neatSheet);
const kindOf = (lit, from = 0) => {
  const at = text4.indexOf(lit, from);
  return noiseOf(text4, at, at + lit.length);
};
same(
  'r4: a stated rate and a row note are left out of the check, the amounts are not',
  [kindOf('1'), kindOf('4.9 人民币'), kindOf('10 '), kindOf('971.97'), kindOf('-699.87')],
  ['rate', 'rate', 'note', null, null],
);
check(
  'r4: the rate and the note are hidden from the model like any figure, so the rate can be used to convert',
  !JSON.parse(readableSpans(text4)).some((s) => /4\.9|10/.test(text4.slice(s.start, s.end))),
);

// "2056677/500 = 4113.354" in the steps of an answer; and an answer sent back said as checked.
same('r4: a fraction in the steps is a decimal', stepText((en, zh) => zh, (id) => id, 3, { action: 'calc', expression: '2056677/500' }, { ok: true, value: '4113.354' }), '算出 4113.354');
same('r4: an answer sent back is said as rewritten', stepText((en, zh) => zh, (id) => id, 3, { action: 'answer' }, { ok: false, error: 'cited_rows_not_seen' }), '重写了回答');

// A difference equal to another line of the report says so.
same(
  'r4: a difference equal to a line of the report',
  gapText({ difference: n(69987, 100), opposite_sign: false, found: [{ side: 'report', rows: [], claim: { id: 'c6', literal: '-699.87', label: '平台费用' } }] }, 'zh'),
  '报告比这种算法多 699.87。差额可能来自报告里「平台费用」的 -699.87（这种算法用的数可能已经扣除了这一项）。',
);

// ---- round 5: a review stopped after ten numbers with "出错：engine_failed", the code shown as it was, nothing logged
const traceback = [
  'Traceback (most recent call last):',
  '  File "/rc/rcweb.py", line 334, in book_next',
  '    out = _replay(env, json.loads(answers_json), rcbook.BOOK_SCHEMA, rcbook.run_book, rcbook.book_body)',
  '  File "/rc/rcbook.py", line 812, in run_book',
  '    findings.update(env.by_row(findings))',
  '  File "/rc/rcbook.py", line 700, in by_row',
  "KeyError: 'a quoted cell 123.45'",
].join('\n');
same('r5: the console gets where the engine failed, never the message', tracebackPlaces(traceback), ['rcweb.py:334 book_next', 'rcbook.py:812 run_book', 'rcbook.py:700 by_row']);
const pending = { claim_id: 'c2', verdict: 'unresolved', reason_code: 'book_pending', steps: [], warnings: [] };
const marked = markFailed({ findings: [{ ...pending, claim_id: 'c1', verdict: 'match', reason_code: 'consistent' }, pending] }, ['c1', 'c2']);
same(
  'r5: a request the engine failed on twice: its waiting numbers get the reason, the others keep theirs',
  marked.findings.map((f) => [f.claim_id, f.verdict, f.reason_code]),
  [['c1', 'match', 'consistent'], ['c2', 'unresolved', 'book_crashed']],
);
same('r5: numbers the program failed on, for the console', crashes(marked.findings), [{ id: 'c2', type: 'engine_error', at: [] }]);
same('r5: the reason a visitor reads', bookReason('book_crashed', undefined, 'zh')?.headline, '程序核对这个数时出错，没有结论。');
check(
  'r5: no code on the page: engine_failed only for an engine that did not start, any code without a message in words',
  errorText('engine_failed', 'zh').includes('无法在这个浏览器中启动') && !/engine|_/.test(errorText('engine_error', 'zh') + errorText('no_such_code', 'zh')),
);

// ---- round 6: one text file (ids, titles, web addresses, long text) on its own: read as a summary, "还差数据", and
// tens of thousands of "numbers" from ids, addresses and text priced as requests
const body = (k) =>
  `示例正文第 ${k} 篇。依据 2023 年发布的第 3 条规定，样本中约 12.5% 的条目需要复核，另有 300 项说明附在文末。这段文字只用于测试，不是真实资料，也不含任何统计结论。` +
  '编造的说明文字重复一遍以拉长篇幅。'.repeat(3);
const corpusRows = [['编号', '标题', '网址', '正文'], ...Array.from({ length: 25 }, (_, i) => [String(i + 1), `示例文章 ${i + 1}`, `https://example.org/doc/${1000 + i}`, body(i + 1)])];
const corpus = { name: 'Sheet1', rows: corpusRows };
const [corpusTable] = tablesOf(corpus);
same('r6: the columns of a text collection', columnRoles(corpusTable), ['id', 'label', 'url', 'text']);
check('r6: a text collection has nothing to check', isCorpus(corpusTable));
const keptCorpus = keepRows([corpusTable]);
const plainCorpus = plainSummary(keptCorpus.tables, keptCorpus.kept, 'zh');
same('r6: it is said in words, with no model request', plainCorpus?.headline, '这是一份文本资料（编号、标题、网址、正文），没有可以核对的数字。');
check('r6: the stand-in text for questions names the table and its columns', tablesText(keptCorpus.tables, keptCorpus.kept).startsWith('数据表「Sheet1」，25 行，4 列'));
// One sheet and nothing to compare it with is never a summary waiting for data.
same('r6: a lone sheet given as the report leaves no data table to check it against', byRoles([corpus], defaultRoles([corpus], 0)).tables.length, 0);
// Read as report text, its ids, web addresses and the numbers inside its text are not numbers to check.
const corpusText = sheetText(corpus);
/** The kind of the number `lit` found right after `before` in the text. */
const kindAt = (lit, before = '') => {
  const at = corpusText.indexOf(before + lit) + before.length;
  return noiseOf(corpusText, at, at + lit.length);
};
same('r6: ids, web addresses and numbers in long text are left out', [kindAt('7', '\n'), kindAt('1007'), kindAt('12.5')], ['list', 'code', 'text']);
const salesText = '项目\t金额\n\n销售额\t1234.50\n\n1\t华东\t88.20\n';
same('r6: an amount in a row of a summary is still a number to check', noiseOf(salesText, salesText.indexOf('1234.50'), salesText.indexOf('1234.50') + 7), null);
// A table of numbers with total rows, on its own: summarised by the model, its totals checked by the program.
const sales = tablesOf({ name: '销量', rows: [['地区', '件数', '金额'], ['华东', '12', '360.00'], ['华南', '8', '240.50'], ['合计', '20', '600.50']] });
check('r6: a table of numbers is no text collection', !isCorpus(sales[0]) && plainSummary(sales, keepRows(sales).kept, 'zh') === null && sales[0].totals?.length === 1);
// A large table is cut to ALONE_ROWS rows, its long cells shortened, and the totals past the cut dropped.
const large = {
  name: '大表',
  headers: ['编号', '正文'],
  rows: Array.from({ length: ALONE_ROWS + 5 }, (_, i) => [String(i + 1), 'x'.repeat(400)]),
  totals: [{ label: '合计', cells: ['', ''], from: 0, to: ALONE_ROWS + 5 }],
};
const cut = keepRows([large]);
same(
  'r6: a large table keeps its first rows, says so, and drops totals it no longer closes',
  [cut.tables[0].rows.length, cut.tables[0].rows[0][1].length, cut.tables[0].totals.length, cut.kept[0]],
  [ALONE_ROWS, 301, 0, { name: '大表', rows: ALONE_ROWS + 5, kept: ALONE_ROWS }],
);

// ---- round 7: a statistical bulletin (PDF) and no data: the page asked for data and could not start
// A table row in a PDF: items far apart on one line are cells; the row stays a line of its own.
const item = (str, x, y) => ({ str, transform: [1, 0, 0, 1, x, y], height: 10, width: str.length * 10 });
const pdf = pdfPagesToText([
  [item('表1 主要农产品产量', 40, 700), item('品种', 40, 680), item('产量（万吨）', 200, 680), item('粮食', 40, 665), item('120.4', 200, 665), item('蔬菜', 40, 650), item('85.1', 200, 650), item('全年粮食产量 120.4 万吨。', 40, 620)],
]);
same('r7: a PDF table keeps its rows and cells', pdf.split('\n\n').slice(1, 4), ['品种\t产量（万吨）', '粮食\t120.4', '蔬菜\t85.1']);
const bulletin =
  '# 示例市 2025 年统计公报（编造数据）\n\n全年地区生产总值 5000.0 亿元，其中第一产业增加值 400.0 亿元。\n\n表1 主要农产品产量\n\n品种\t产量（万吨）\n\n粮食\t120.4\n\n蔬菜\t85.1\n\n水果\t40.2\n\n全年粮食产量 120.4 万吨。\n';
const found = reportTables(bulletin);
same(
  'r7: the tables written in a report are its data, named by the line above',
  found.tables.map((t) => [t.name, t.headers, t.rows.length]),
  [['表1 主要农产品产量', ['品种', '产量（万吨）'], 3]],
);
const at = (lit, from = 0) => bulletin.indexOf(lit, from);
const claimsOf = [
  ['c1', '5000.0 亿元', at('5000.0')],
  ['c2', '400.0 亿元', at('400.0')],
  ['c3', '120.4', at('120.4')],
  ['c4', '120.4 万', at('120.4', at('全年粮食'))],
].map(([claim_id, literal, start]) => ({ claim_id, literal, location: { start, end: start + 5 }, parse_reason: null }));
const mine = ownTable(claimsOf, new Set(), found.spans);
same('r7: the report\'s other numbers make one more table, by id', [mine.name, mine.own, mine.rows.map((r) => r[0])], [OWN, true, ['c1', 'c2', 'c4']]);
same('r7: numbers inside its tables are data, not checked or listed', [...tableIds(claimsOf, found.spans)], ['c3']);
check(
  'r7: a check of a report against itself leaves its table numbers out of the list',
  quietIds({ report: bulletin, result: { claims: claimsOf, findings: [] }, own: { spans: found.spans } }).has('c3'),
);
// A browser prints a table cell gap as one space item as wide as the gap; a header that wraps is joined back.
const wide = (str, x, y, w) => ({ str, transform: [1, 0, 0, 1, x, y], height: str.trim() ? 7 : 0, width: w });
const printed = pdfPagesToText([
  [
    wide('表2 主要商品进口（编造数据）', 40, 760, 120), { ...wide('', 40, 760, 0), hasEOL: true },
    wide('商品', 40, 748, 14), wide(' ', 54, 748, 90), wide('单位', 144, 748, 14), { ...wide('', 0, 748, 0), hasEOL: true },
    wide('金额（亿元）', 200, 740, 42), { ...wide('', 0, 740, 0), hasEOL: true },
    wide('大米', 40, 730, 14), wide(' ', 54, 730, 90), wide('万吨', 144, 730, 14), wide(' ', 158, 730, 40), wide('321', 200, 730, 12), { ...wide('', 0, 730, 0), hasEOL: true },
    wide('小麦', 40, 720, 14), wide(' ', 54, 720, 90), wide('万吨', 144, 720, 14), wide(' ', 158, 720, 40), wide('210', 200, 720, 12), { ...wide('', 0, 720, 0), hasEOL: true },
  ],
]);
same(
  'r7: a printed table: wide spaces are cells, the wrapped header is joined, the title names it',
  reportTables(printed).tables.map((t) => [t.name, t.headers, t.rows]),
  [['表2 主要商品进口（编造数据）', ['商品', '单位', '金额（亿元）'], [['大米', '万吨', '321'], ['小麦', '万吨', '210']]]],
);
same('r7: what a number that needs outside data says', bookReason('book_external', { missing: '需要上一年的数' }, 'zh')?.short, '需要外部数据');

// ---- round 8: a real bulletin checked against itself: footnote numbers and table numbers matched each other, most
// numbers were changes against last year, and a browser's print header and a web page's menu were read as tables
const prose = '全年地区生产总值比上年增长[2]4.6%。第一产业增加值占地区生产总值比重为8.3%，比上年提高0.7个百分点。见表1。\n';
const kind = (lit) => {
  const at = prose.indexOf(lit);
  return noiseOf(prose, at, at + lit.length);
};
same('r8: a footnote marker and the number of a table are not numbers to check', [kind('2'), kind('1'), kind('8.3')], ['list', 'list', null]);
const claims8 = ['4.6%', '8.3%', '0.7'].map((literal, k) => {
  const start = prose.indexOf(literal);
  return { claim_id: `c${k + 1}`, literal, location: { start, end: start + literal.length }, parse_reason: null };
});
same('r8: a rate or a change against last year needs outside data; a share does not', [...comparedIds(prose, claims8)], ['c1', 'c3']);
// r18: a census (made-up) gives each level with its change and the rate of that change: the rate is worked out from the
// two and is asked about; a rate without them, and a change in percentage points, still need outside data.
const census18 = '全国共有门店2400.0万个，比2018年末增加400.0万个，增长20.0%；从业人员1900.0万人，减少100.0万人，下降5.0%。营业收入比上年增长7.5%。零售占比32.0%，比2018年末下降2.0个百分点。\n';
let from18 = 0;
const claims18 = ['2400.0万', '400.0万', '20.0%', '1900.0万', '100.0万', '5.0%', '7.5%', '32.0%', '2.0'].map((literal, k) => {
  const start = census18.indexOf(literal, from18);
  from18 = start + literal.length;
  return { claim_id: `c${k + 1}`, literal, location: { start, end: start + literal.length }, parse_reason: null };
});
same('r18: a rate next to its level and change is asked about; the others need outside data', [...comparedIds(census18, claims18)], ['c7', 'c9']);
const page = (lines) => lines.map(([str, y, extra]) => ({ str, transform: [1, 0, 0, 1, 40, y], height: 7, width: str.length * 7, hasEOL: true, ...extra }));
same(
  'r8: the date and title a browser prints at the top of a page, and its address and page number at the bottom, are dropped',
  pdfPagesToText([page([['2026/12/21 14:03 示例统计公报（编造） - 示例网站', 800], ['全年收入 500 亿元。', 700], ['https://example.org/a/b.html 3/9', 40]])]),
  '全年收入 500 亿元。\n',
);
const clipped = reportTables(
  [
    '表9\t对外投资额（编造数据）',
    '行业',
    '金额（亿元）',
    '比',
    '总计\t1040',
    '制造业\t201',
    '建筑业\t30',
    '2026/02/28 09:30\t来源：示例\t字体：\t小\t中\t大',
    '首页\t机构\t新闻\t数据',
  ].join('\n\n') + '\n',
);
same(
  'r8: a cut-off column leaves the header wider than the rows: the leftmost names are theirs; a menu bar is no table',
  clipped.tables.map((t) => [t.name, t.headers, t.rows.length]),
  [['表9 对外投资额（编造数据）', ['行业', '金额（亿元）'], 2]],
);

// ---- round 9: the free daily allowance ran out mid-review; the numbers it did not reach looked like ones that need
// outside data, and the page's request estimate was low
const waiting9 = { claim_id: 'c3', verdict: 'unresolved', reason_code: 'book_pending', steps: [], warnings: [] };
const outside9 = { claim_id: 'c2', verdict: 'unresolved', reason_code: 'book_external', steps: [], warnings: [], book: { missing: 'compared_with_last_year' } };
const stopped9 = markStopped({ findings: [{ ...waiting9, claim_id: 'c1', verdict: 'match', reason_code: 'consistent' }, outside9, waiting9] }, ['c1', 'c2', 'c3'], 'relay_limit');
same(
  'r9: numbers the free allowance did not reach say so, apart from those that need outside data',
  stopped9.findings.map((f) => [f.claim_id, f.reason_code]),
  [['c1', 'consistent'], ['c2', 'book_external'], ['c3', 'book_quota']],
);
same(
  'r9: what such a number says',
  [bookReason('book_quota', { stopped: 'relay_limit' }, 'zh')?.headline, bookReason('book_external', { missing: 'compared_with_last_year' }, 'zh')?.short],
  ['今天的免费额度用完了，这个数没有核对。下次打开时会接着核对，也可以在"设置"里填入自己的密钥。', '需要外部数据'],
);
same('r9: the requests a review makes: a summary, two for each ten, a second reading for a third of the tens', reviewPlan(40, []).calls, 11);

// ---- round 10: an official bulletin on its own: evidence in yuan for a number written in 亿元, cards for numbers
// that need outside data, and counts over the 40 checked instead of the whole report
const e = (n, d = 1) => ({ numerator: String(n), denominator: String(d) });
same('r10: a value is shown in the unit the report writes it in', [inWritten(e(501500000000), '5000.0 亿元'), inWritten(e(49504950495, 1000000), '49505 元')], ['5,015 亿元', '≈ 49,505 元']);
const worked = {
  kind: 'amount',
  add: [{ sign: 'plus', table: OWN, function: 'sum', column: '数值', filters: [], rows: [1], value: e(40120000000), literal: '401.2 亿元' }],
  divide_by: [{ sign: 'plus', table: OWN, function: 'sum', column: '数值', filters: [], rows: [2], value: e(8, 100), literal: '8.0%' }],
  range: { low: e(498304), high: e(504697), coarse: '8.0%' },
};
same('r10: the report\'s own numbers read as written in a calculation', bookFormula(worked, e(501500000000), false, 'zh', '5000.0 亿元'), '401.2 亿元 ÷ 8.0% = 5,015 亿元');
same(
  'r10: a number worked back from a rounded share says its range and why',
  rangeNote({ range: { low: e(498304000000), high: e(504697000000), coarse: '8.0%' } }, '5000.0 亿元', 'zh'),
  '8.0% 只有一位小数，用报告里取整后的数算出的范围是 4,983.04 亿元 到 5,046.97 亿元，报告值在范围内。',
);
same(
  'r10: a figure per head says the average population it used',
  averageNote({ per_capita: { end: '1000 万', change: '20 万', direction: '减少', start: e(10200000), average: e(10100000) } }, 'zh'),
  '按年平均人口计算：年初 1,020 万（年末 1000 万，比上年末减少20 万），平均 1,010 万。',
);
same('r10: without the year\'s change, a figure per head has no verdict', bookReason('book_per_capita', undefined, 'zh')?.short, '人均值口径');
// Counts over the whole report, not the numbers checked this time.
const text10 = '全年收入 500 亿元，比上年增长 5.0%。\n\n其中，甲 200 亿元，乙 300 亿元。\n\n年末职工 12 万人。\n';
const claim10 = (claim_id, literal, from = 0) => {
  const start = text10.indexOf(literal, from);
  return { claim_id, literal, location: { start, end: start + literal.length }, parse_reason: null };
};
const claims10 = [claim10('c1', '500 亿元'), claim10('c2', '5.0%'), claim10('c3', '200 亿元'), claim10('c4', '300 亿元'), claim10('c5', '12 万人')];
const pending10 = (id) => ({ claim_id: id, verdict: 'unresolved', reason_code: 'book_pending', steps: [], warnings: [] });
const begun10 = ownStart(text10, { claims: claims10, findings: claims10.map((c) => pending10(c.claim_id)) }, []);
begun10.result.findings[0] = { claim_id: 'c1', verdict: 'match', reason_code: 'consistent', steps: [], warnings: [] };
begun10.result.findings[4] = { claim_id: 'c5', verdict: 'unresolved', reason_code: 'book_quota', steps: [], warnings: [], book: { stopped: 'relay_limit' } };
same(
  'r10: one count for the whole report: compared with last year, checked, not reached, waiting',
  ownCounts({ report: text10, result: begun10.result, own: { spans: [] } }),
  { total: 5, lastYear: 1, outside: 0, raw: 0, cut: 0, waiting: 2, quota: 1, checked: 1 },
);
same('r10: numbers with another number in their paragraph go first', related(text10, claims10, ['c5', 'c1', 'c3'], new Set()), ['c1', 'c3', 'c5']);
same('r10: a request that failed says why on each number', bookReason('book_quota', { stopped: 'timeout' }, 'zh')?.headline, '请求等待太久，这个数没有核对。下次打开时会再试。');

// A long report checked against itself (made-up): 30 paragraphs with two numbers each, then a key number of the
// summary alone in its paragraph. The key numbers take the first places; before, the numbers with a neighbour went
// first and pushed it past BOOK_CAP, so the summary showed it as not checked yet.
const parts11 = Array.from({ length: 30 }, (_, i) => `第${i + 1}项收入 ${100 + i} 亿元，支出 ${50 + i} 亿元。`);
const text11 = [...parts11, '全部产值 9876 亿元。', '年末网点 321 个。'].join('\n\n') + '\n';
const claims11 = [...text11.matchAll(/\d+ (?:亿元|个)/g)].map((m, k) => ({
  claim_id: `c${k + 1}`,
  literal: m[0],
  location: { start: m.index, end: m.index + m[0].length },
  parse_reason: null,
}));
const key11 = claims11.find((c) => c.literal === '9876 亿元').claim_id;
const check11 = (summary) => ({
  report: text11,
  result: { claims: claims11, findings: claims11.map((c) => pending10(c.claim_id)) },
  own: { spans: [] },
  summary,
});
const order11 = reviewOrder(check11({ key: [{ id: key11 }, { id: 'c1' }] }));
same('r11: the summary\'s key numbers take the first places', [order11.slice(0, BOOK_CAP).includes(key11), order11[0], order11[1]], [true, key11, 'c1']);
same('r11: the rest keep the paragraph order', [order11.length, order11[2], order11.at(-1)], [claims11.length, 'c2', claims11.at(-1).claim_id]);
same('r11: without a summary, numbers with a neighbour go first', reviewOrder(check11(null)).slice(0, BOOK_CAP).includes(key11), false);
same(
  'r11: a key number always gets a place: the summary picks fewer numbers than BOOK_CAP',
  Number(/^KEY_NUMBERS = (\d+)/m.exec(fs.readFileSync(new URL('../engine-py/rcsum.py', import.meta.url), 'utf8'))?.[1]) <= BOOK_CAP,
  true,
);

// A text report with one CSV or one worksheet (made-up): checked against the data's tables like a whole workbook,
// not through column settings. The page used to find no tables here (dataTables gives them only to a whole workbook
// or a table file), so it took the single-table check.
const csv12 = '月份,果园,品种,线上（元）\n2026-07,甲园,苹果,1200\n2026-08,甲园,苹果,1500\n2026-08,乙园,梨,500\n';
const fromCsv12 = sheetTables({ csvName: 'sales.csv', csvText: csv12, csvSource: undefined });
const sheet12 = { name: '销售', rows: csv12.trim().split('\n').map((l) => l.split(',')) };
const fromSheet12 = sheetTables({
  csvName: 'sales.xlsx',
  csvText: csv12,
  csvSource: { kind: 'xlsx', fileName: 'sales.xlsx', sheets: [sheet12], sheet: 0 },
});
same(
  'r12: a CSV with a text report gives the data table',
  fromCsv12.map((t) => [t.name, t.headers, t.rows.length]),
  [['sales.csv', ['月份', '果园', '品种', '线上（元）'], 3]],
);
same(
  'r12: the same data as a worksheet gives the same table',
  fromSheet12.map((t) => [t.headers, t.rows]),
  fromCsv12.map((t) => [t.headers, t.rows]),
);
same('r12: no data, no tables', sheetTables({ csvName: '', csvText: '', csvSource: undefined }), []);

// Numbers that need data from outside the report (made-up): shown and counted apart from 待确认, in grey, on the page
// and in its exports. Their verdict stays unresolved.
const item13 = (reported, verdict, reason_code) => ({
  reported,
  verdict,
  finding: { reason_code, book: null },
  claim: { sentence: `全年数值 ${reported}。` },
  headline: reason_code,
  detail: undefined,
  computed: undefined,
  formulaText: undefined,
  cellRefs: [],
});
const items13 = [
  item13('120 亿元', 'match', 'consistent'),
  item13('5.0%', 'unresolved', 'book_external'),
  item13('3.2 万吨', 'unresolved', 'book_own_unclear'),
  item13('88 亿美元', 'unresolved', 'book_external'),
  item13('40 亿元', 'mismatch', 'value_differs'),
];
same('r13: how each number is shown', items13.map(shownOf), ['match', 'outside', 'unresolved', 'outside', 'mismatch']);
same('r13: counted apart', shownCounts(items13), { match: 1, mismatch: 1, unresolved: 1, outside: 2, cut: 0, raw: 0, lastyear: 0 });
// r17: a figure per head whose report gives the population only at the year's end needs the average from outside; a
// reading that does not come out through a ratio (口径可能不同) stays to be confirmed.
same(
  'r17: per head with the year-end population only needs outside data',
  [item13('9.8 万元', 'unresolved', 'book_per_capita'), item13('3.2 万吨', 'unresolved', 'book_own_unclear')].map(shownOf),
  ['outside', 'unresolved'],
);
// r14: a bulletin checked against its own tables, the page narrowed to its key numbers: the first box said 10 numbers
// checked while the others counted all 40. Every box counts the same numbers.
const key14 = items13.slice(0, 2);
same('r14: a workbook check counts every number in every box', stripCounts(items13, key14, true), { match: 1, mismatch: 1, unresolved: 1, outside: 2, cut: 0, raw: 0, lastyear: 0, all: 5 });
same('r14: another check counts the numbers shown', stripCounts(items13, key14, false), { match: 1, mismatch: 0, unresolved: 0, outside: 1, cut: 0, raw: 0, lastyear: 0, all: 2 });
// r15: then the 待确认 box counted 1 while the list under it, taken from the key numbers alone, said none matched.
same('r15: the list under a box holds the numbers it counts', listedOf(items13, key14, true, 'unresolved').map((i) => i.reported), ['3.2 万吨']);
same('r15: and the key numbers first under the first box', listedOf(items13, key14, true, 'all').length, 2);
// lib/exports.ts imports without file extensions, as the bundler allows: loaded through the same resolve hook as the
// SciTab scripts.
register('./scitab/resolve.mjs', import.meta.url);
const { checkDoc } = await import('../src/lib/exports.ts');
const model13 = { check: { reportName: '公报.pdf', csvName: '', title: '编造的公报' }, items: items13 };
const doc13 = outsideApart(checkDoc(model13, null, 'zh'), items13, 'zh');
const at13 = doc13.blocks.findIndex((b) => b.heading === '核验结果');
same(
  'r13: the export counts them apart and says 需外部数据 in the verdict column',
  [doc13.blocks[at13 + 1].text, doc13.blocks[at13 + 2].table.slice(1).map((r) => r[2])],
  ['共 5 个数字：不一致 1，待确认 1，需外部数据 2，一致 1。', ['一致', '需外部数据', '待确认', '需外部数据', '不一致']],
);
const en13 = outsideApart(checkDoc(model13, null, 'en'), items13, 'en');
same('r13: in English too', en13.blocks[en13.blocks.findIndex((b) => b.heading === 'Numbers checked') + 1].text, '5 numbers: 1 mismatch, 1 need review, 2 need outside data, 1 match.');
same('r13: the verdicts themselves are unchanged', items13.map((i) => i.verdict), ['match', 'unresolved', 'unresolved', 'unresolved', 'mismatch']);

// ---- round 16: a web page printed wider than the paper (made-up): the browser cut every full line at the printable
// edge, where the page number of the footer ends. "从业人员1885" was the start of a larger figure, and a total checked
// against it came out 不一致.
const at16 = (str, x, y, w) => ({ str, transform: [1, 0, 0, 1, x, y], height: 16, width: w, hasEOL: true });
const census = (ends) =>
  pdfPagesToText([
    [
      at16('全国法人单位从业人员31250.6万人，第二产业从业人员12400.2万人；第三产业从业人员1885', 187.5, 800, ends[0] - 187.5),
      at16('个体经营户从业人员9012.7万人，其中女性从业人员4120.3万人，这一行也到了纸', 187.5, 783, ends[1] - 187.5),
      at16('最后一行没有到边。', 187.5, 766, 100),
      at16('2026/12/22 20:27 示例普查公报（编造） - 示例网站', 24, 819, 400),
      at16('https://example.org/a.html 2/3', 24, 16, 546),
    ],
  ]);
const cut16 = census([573.5, 572.5]);
same(
  'r16: lines that run past the printed edge are marked where they were cut; the header and footer go',
  cut16,
  '全国法人单位从业人员31250.6万人，第二产业从业人员12400.2万人；第三产业从业人员1885⟨…⟩个体经营户从业人员9012.7万人，其中女性从业人员4120.3万人，这一行也到了纸⟨…⟩最后一行没有到边。\n',
);
const at16n = (n) => cut16.indexOf(n);
same(
  'r16: digits cut at the edge are a piece of a number; whole numbers stay',
  ['1885', '12400.2', '31250.6'].map((n) => noiseOf(cut16, at16n(n), at16n(n) + n.length)),
  ['part', null, null],
);
same('r16: the page says the lines were cut', [isClipped(cut16), isClipped(census([569, 565]))], [true, false]);
same('r16: a print whose lines stay inside the edge is left as it is', census([569, 565]).includes('⟨…⟩'), false);

// ---- round 19: the same print (made-up text). A change in percentage points whose verb lost its first character at a
// cut ("高3.6个百分点" from 提高), or whose 百分点 lost its end ("下降0.7个百分⟨…⟩"), compares with an earlier year all
// the same. A year left at the end of a cut line ("占比与2020", 年 lost) is no figure, also where the line has no mark.
const cut19 =
  '东部地区门店1200.0万个，占50.0%，比2018年末下降0.7个百分⟨…⟩\n\n高3.6个百分点；北部地区300.0万个，占12.5%，占比与2020⟨…⟩\n\n' +
  '东北地区门店90.0万个，占比与2019\n';
let from19 = 0;
const claims19 = ['1200.0万', '50.0%', '0.7', '3.6个百分点', '300.0万', '12.5%', '90.0万'].map((literal, k) => {
  const start = cut19.indexOf(literal, from19);
  from19 = start + literal.length;
  return { claim_id: `c${k + 1}`, literal, location: { start, end: start + literal.length }, parse_reason: null };
});
same('r19: a change in percentage points cut at either end still compares with an earlier year', [...comparedIds(cut19, claims19)], ['c3', 'c4']);
same(
  'r19: a year at the end of a cut line, marked or not, is no figure',
  ['2020⟨', '2019\n'].map((y) => noiseOf(cut19, cut19.indexOf(y), cut19.indexOf(y) + 4)),
  ['part', 'part'],
);
same('r19: a year at the end of a line of a page that was not cut stays', noiseOf('占比与2019\n', 3, 7), null);
same(
  'r19: a reading across a cut line, and a number agreeing with the share of its sentence, say so',
  [bookReason('book_own_unclear', { clipped: true }, 'zh')?.short, relationNote({ relation: { literal: '50.0%', reading: '' } }, 'zh')],
  ['文字被截断', '同一句里的 50.0% 是用这个数算的，算出来与报告一致。'],
);

// ---- round 20: a check saved before the reader marked cut lines (the print of round 16) and made new for a later
// version kept the text it was first read as: no line marked as cut, so none of the cut-line rules applied. A new
// check keeps the file a reader read; a check made new reads it again.
const pdf20 = new File([new Uint8Array([37, 80, 68, 70, 45])], '示例普查公报.pdf', { type: 'application/pdf' });
const kept20 = await keptFile({ reportText: cut16, reportFile: pdf20 });
same('r20: a new check keeps the file its text was read from', [kept20?.name, [...(kept20?.bytes ?? [])]], ['示例普查公报.pdf', [37, 80, 68, 70, 45]]);
same(
  'r20: text decoded by hand or a worksheet keeps no file',
  (await Promise.all([{ reportSource: {} }, { reportBook: {} }, { reportSheet: 0 }].map((x) => keptFile({ reportText: 'x', reportFile: pdf20, ...x })))).map(Boolean),
  [false, false, false],
);
const old20 = { report: cut16.replaceAll('⟨…⟩', ''), reportFile: kept20 };
let read20 = null;
const reader20 = async (f) => {
  read20 = [f.name, [...new Uint8Array(await f.arrayBuffer())]];
  return { reportText: cut16 };
};
const renewed20 = await renewedText(old20, reader20);
same('r20: a check made new reads its file again, and its cut lines are marked', [renewed20 === cut16, isClipped(renewed20)], [true, true]);
same('r20: the file read is the one that was kept', read20, ['示例普查公报.pdf', [37, 80, 68, 70, 45]]);
const failed20 = async () => {
  throw new Error('pdf_unreadable');
};
same(
  'r20: with no file, or a reading that fails or is not text, the saved text stays',
  (
    await Promise.all([
      renewedText({ report: old20.report }, reader20),
      renewedText(old20, failed20),
      renewedText(old20, async () => ({ reportText: cut16, reportSource: {} })),
      renewedText(old20, async () => ({ reportText: ' ' })),
    ])
  ).map((t) => t === old20.report),
  [true, true, true, true],
);

// ---- round 21: a report checked against itself (made-up text, printed wider than the paper) whose numbers cannot be
// settled from it were all shown as 需外部数据, read as the site not finishing. The program tells them apart: a figure
// the report gives with nothing to work it out from is 原始数据; one whose checking numbers a cut line took is
// 原文被截断; one compared with last year stays set aside (需要上年数据).
const text21 =
  '一、数据质量\n\n事后抽查表明，数据综合差错率为2.3‰，数据质量符合标⟨…⟩\n\n二、门店资产\n\n全国门店资产总计1⟨…⟩\n\n' +
  '元，东区120.0万亿元。负债合计80.5万亿元；其中，东⟨…⟩\n\n元。门店营业收入50.2万亿元，利润率⟨…⟩\n\n为3.1%。全国门店630.0万个，比2020年末增长8.0%。\n';
let from21 = 0;
const claims21 = ['2.3', '120.0万亿', '80.5万亿', '50.2万亿', '3.1%', '630.0万', '8.0%'].map((literal, k) => {
  const start = text21.indexOf(literal, from21);
  from21 = start + literal.length;
  return { claim_id: `c${k + 1}`, literal, location: { start, end: start + literal.length }, parse_reason: null };
});
const outside21 = (c) => ({ claim_id: c.claim_id, verdict: 'unresolved', reason_code: 'book_external', book: c.literal === '8.0%' ? { missing: 'compared_with_last_year' } : { missing: '表格中没有数据' } });
const findings21 = claims21.map(outside21);
const kinds21 = claims21.map((c, k) => outsideKind(text21, c, findings21[k]));
same(
  'r21: a figure with nothing to work it out from is raw; one whose total, parts or level a cut line took is cut; last year stays apart',
  kinds21,
  ['raw', 'cut', 'cut', 'raw', 'cut', 'raw', 'lastyear'],
);
same(
  'r21: a cut line with no figure and no relation to the number does not make it cut; a page with no cut never does',
  [nearCut(text21, claims21[0].location.start, claims21[0].location.end), nearCut('全国门店资产总计950.0万亿元。', 8, 13)],
  [false, false],
);
same(
  'r21: a number with a verdict, or one the review has not reached, is none of these',
  [outsideKind(text21, claims21[0], { verdict: 'match', reason_code: 'consistent' }), outsideKind(text21, claims21[0], { verdict: 'unresolved', reason_code: 'book_pending' })],
  [undefined, undefined],
);
const counts21 = ownCounts({ report: text21, result: { claims: claims21, findings: findings21 }, own: { spans: [] } });
same('r21: the header counts each cause', [counts21.lastYear, counts21.raw, counts21.cut, counts21.outside], [1, 3, 3, 6]);
const items21 = claims21.map((c, k) => ({ id: c.claim_id, verdict: 'unresolved', finding: findings21[k], outside: kinds21[k] }));
const strip21 = stripCounts(items21, items21, true);
same(
  'r21: each cause has a box, and a box lists exactly the numbers it counts',
  OUTSIDE_KINDS.map((k) => [k, strip21[k], listedOf(items21, items21, true, k).map((i) => i.id).join(',')]),
  [
    ['cut', 3, 'c2,c3,c5'],
    ['raw', 3, 'c1,c4,c6'],
    ['outside', 0, ''],
    ['lastyear', 1, 'c7'],
  ],
);
same('r21: shown as such, and no longer as needing outside data', [items21.map(shownOf).join(','), strip21.outside], ['raw,cut,cut,raw,cut,raw,lastyear', 0]);
same(
  'r21: a workbook check keeps needing outside data',
  shownOf({ verdict: 'unresolved', finding: { reason_code: 'book_external' } }),
  'outside',
);
same(
  'r21: the reasons say why, in the words of the boxes, and never of a table',
  [outsideNote('raw', 'zh'), outsideNote('cut', 'zh'), outsideShort('lastyear', 'zh')],
  [
    '报告里没有能算出它的数（分项、总数、占比或增速），这是报告给出的原始数，只能对照原始来源。',
    '用来核对它的数在打印网页时被截掉了（文中标 ⟨…⟩ 处），本文件和原网页都没能补回来。',
    '和上年的比较',
  ],
);
const doc21 = outsideApart(
  { title: 'x', blocks: [{ heading: '核验结果' }, { text: '' }, { table: [['数字', '结论'], ...claims21.map((c) => [c.literal, '待确认'])] }] },
  items21,
  'zh',
);
same(
  'r21: the export counts and labels them as the page does',
  [doc21.blocks[1].text, doc21.blocks[2].table.slice(1).map((r) => r[1]).join(',')],
  ['共 7 个数字：不一致 0，待确认 0，原文被截断 3，原始数据 3，需要上年数据 1，一致 0。', '原始数据,原文被截断,原文被截断,原始数据,原文被截断,原始数据,需要上年数据'],
);
same(
  'r21: a number written with ‰ is listed with it',
  [writtenLiteral(text21, '2.3', claims21[0].location.end), writtenLiteral(text21, '120.0万亿', claims21[1].location.end), writtenLiteral('2.3‰', '2.3‰', 4)],
  ['2.3‰', '120.0万亿', '2.3‰'],
);

// ---- round 22: a web page printed wider than the paper lost the ends of its lines, and the site asked the person to
// find them. The footer carries the page's address: the page is read through /api/page and, when it is the same
// document, each cut is filled with the words the page has there. Made-up bulletin and page.
const html22 = (body) =>
  new TextEncoder().encode(`<html><head><meta charset="utf-8"><title>示例</title></head><body><nav>首页 新闻 数据</nav>${body}</body></html>`);
const article22 =
  '<h1>示例城市统计公报</h1><p>全年地区生产总值8000.0亿元，比上年增长5.0%。其中，第一产业增加值400.0亿元，第二产业增加值3000.0亿元，第三产业增加值4600.0亿元。年末常住人口1200.0万人，比上年末增加12.0万人，增长1.0%；城镇人口900.0万人，乡村人口300.0万人。</p><p>全年居民人均可支配收入56000元，比上年增长6.0%。</p>';
const page22 = pageText({ type: 'text/html', bytes: html22(article22) });
const pdf22 =
  '示例城市统计公报\n\n全年地区生产总值8000.0亿元，比上年增长5.0%。其中，第一产业增加值400.0亿元，第二产业增加值3000.0⟨…⟩\n\n4600.0亿元。年末常住人口1200.0万人，比上年末增加12.0万人，增长1.0%；城镇人口900.0万人，乡村人⟨…⟩\n\n全年居民人均可支配收入56000元，比上年增长6.0%。\n';
const whole22 =
  '示例城市统计公报\n\n全年地区生产总值8000.0亿元，比上年增长5.0%。其中，第一产业增加值400.0亿元，第二产业增加值3000.0亿元，第三产业增加值4600.0亿元。年末常住人口1200.0万人，比上年末增加12.0万人，增长1.0%；城镇人口900.0万人，乡村人口300.0万人。\n\n全年居民人均可支配收入56000元，比上年增长6.0%。\n';
const filled22 = fillCuts(pdf22, page22);
same('r22: the same page fills every cut, and a sentence the cut split goes on', [filled22.same, filled22.filled, filled22.text], [true, 2, whole22]);
same('r22: a page holding its text twice still fills', fillCuts(pdf22, pageText({ type: 'text/html', bytes: html22(article22 + article22) })).text, whole22);
const menu22 = pdf22.replace('3000.0⟨…⟩\n\n', '3000.0⟨…⟩\n\n首页 新闻 数据⟨…⟩\n\n');
same('r22: the menu bar a browser printed between two cuts is passed over', fillCuts(menu22, page22), { text: whole22, filled: 3, same: true });
const other22 = pageText({ type: 'text/html', bytes: html22('<p>另一份公报：全年粮食产量700.0万吨，比上年增长2.0%。年末耕地面积300.0万亩。</p>') });
same('r22: another page is refused, nothing filled', fillCuts(pdf22, other22), { text: pdf22, filled: 0, same: false });
check('r22: the same document means most of the PDF is in the page', SAME_SHARE >= 0.75 && SAME_SHARE < 1);
const twice22 = pageText({
  type: 'text/html',
  bytes: html22(article22 + article22.replace('亿元，第三产业增加值', '亿元，其余产业增加值')),
});
same('r22: words that differ between two places on the page leave the cut', fillCuts(pdf22, twice22).text.split(CLIPPED).length - 1, 1);
const get22 = (bytes) => async (address) => ({ url: address, type: 'text/html; charset=utf-8', bytes });
const at22 = { name: 'bulletin.pdf', address: 'https://stats.example.org/2026/bulletin.html' };
const ok22 = await fillPrinted(pdf22, at22, { get: get22(html22(article22)) });
const bad22 = await fillPrinted(pdf22, at22, { get: get22(html22('<p>另一份公报：全年粮食产量700.0万吨，比上年增长2.0%。年末耕地面积300.0万亩，比上年增加1.0万亩。</p>')) });
const down22 = await fillPrinted(pdf22, at22, {
  get: async () => {
    throw new Error('page_unreachable');
  },
});
same(
  'r22: filled, or the cuts kept as they were with the reason',
  [ok22.text === whole22, ok22.fill, bad22.text === pdf22, bad22.fill.why, down22.text === pdf22, down22.fill.why, isClipped(down22.text)],
  [true, { own: 0, page: 2, left: 0, host: 'stats.example.org', url: 'https://stats.example.org/2026/bulletin.html' }, true, 'mismatch', true, 'unreachable', true],
);
same(
  'r22: one line says what happened, naming the site read',
  [fillNote(ok22.fill, 'zh'), fillNote(down22.fill, 'zh'), fillNote(bad22.fill, 'zh')],
  [
    '这份 PDF 是打印的网页，行尾被截掉了 2 处：从原网页（stats.example.org）补全 2 处。',
    '这份 PDF 是打印的网页，行尾被截掉了 2 处，没有补全：原网页（stats.example.org）打不开。',
    '这份 PDF 是打印的网页，行尾被截掉了 2 处，没有补全：读取了原网页（stats.example.org），但网页内容和 PDF 对不上。',
  ],
);
same(
  'r22: the address a browser printed in the footer, unless it was shortened',
  [
    printedAddress([page([['正文一行', 700], ['https://stats.example.org/2026/bulletin.html 1/2', 20]])]),
    printedAddress([page([['正文一行', 700], ['https://stats.example.org/2026/very-long-…/bulletin.html 1/2', 20]])]),
    printedAddress([page([['正文一行', 700], ['file:///C:/bulletin.html 1/2', 20]])]),
  ],
  ['https://stats.example.org/2026/bulletin.html', undefined, undefined],
);
const calls22 = [];
const fake22 = (status, headers, body) => async (url, init) => {
  calls22.push([url, init?.headers?.['x-reportcheck']]);
  return new Response(body, { status, headers });
};
const got22 = await fetchPage('https://stats.example.org/a b.html', fake22(200, { 'x-page-url': 'https://stats.example.org/a%20b.html', 'x-page-type': 'text/html' }, 'x'));
const failed22 = async (f) => {
  try {
    await fetchPage('https://stats.example.org/a.html', f);
    return 'read';
  } catch (e) {
    return e.message;
  }
};
same(
  'r22: the page asks the site for the page, and tells its errors apart',
  [
    calls22[0],
    got22.url,
    await failed22(fake22(200, { 'content-type': 'text/html' }, '<html>the site itself</html>')),
    await failed22(fake22(429, { 'content-type': 'application/json' }, '{"error":{"type":"page_limit"}}')),
    await failed22(fake22(400, { 'content-type': 'application/json' }, '{"error":{"type":"address"}}')),
    await failed22(fake22(502, {}, 'bad gateway')),
    await failed22(async () => {
      throw new TypeError('offline');
    }),
  ],
  [['/api/page?url=https%3A%2F%2Fstats.example.org%2Fa%20b.html', 'page'], 'https://stats.example.org/a%20b.html', 'page_unreachable', 'page_limit', 'page_address', 'page_unreachable', 'page_unreachable'],
);
same(
  'r22: a page that holds its text again for small screens is read once; table rows and short lines may repeat',
  htmlToText(`${article22}<table><tr><td>项目</td><td>数值</td></tr></table><p>单位：亿元</p><div class="mobile pchide">${article22}<table><tr><td>项目</td><td>数值</td></tr></table><p>单位：亿元</p></div>`),
  [
    '# 示例城市统计公报',
    '全年地区生产总值8000.0亿元，比上年增长5.0%。其中，第一产业增加值400.0亿元，第二产业增加值3000.0亿元，第三产业增加值4600.0亿元。年末常住人口1200.0万人，比上年末增加12.0万人，增长1.0%；城镇人口900.0万人，乡村人口300.0万人。',
    '全年居民人均可支配收入56000元，比上年增长6.0%。',
    '项目\t数值',
    '单位：亿元',
    '# 示例城市统计公报',
    '项目\t数值',
    '单位：亿元',
  ].join('\n\n') + '\n',
);
const saved22 = { report: whole22, reportFile: kept20, reportFill: ok22.fill };
same(
  'r22: a check made new reads the page again; one that cannot be read now keeps the text it was filled to',
  [
    await renewedReport(saved22, async () => ({ reportText: pdf22, reportFill: down22.fill })),
    await renewedReport({ report: pdf22, reportFile: kept20 }, async () => ({ reportText: whole22, reportFill: ok22.fill })),
    await renewedReport({ ...saved22, report: 'older' }, async () => ({ reportText: whole22, reportFill: ok22.fill })),
  ],
  [
    { report: whole22, reportFill: ok22.fill },
    { report: whole22, reportFill: ok22.fill },
    { report: whole22, reportFill: ok22.fill },
  ],
);

// ---- round 23: the lost ends of a printed web page's lines are found without the person: first in the file itself
// (a sentence it prints again in full elsewhere), then in the page it came from; without an address in the footer, a
// web search by its title and first lines names candidates, each read and used only when it is the same document.
// Made-up report and pages.
const own23 =
  [
    '示例县农业发展报告',
    '要点：全县粮食播种面积达到52.0万亩，比上年增加1.5万亩；粮食总产量26.0万吨，比上年增长3.0%。',
    '一、粮食生产。全县粮食播种面积达到52.0万亩，比上年增加1.5万⟨…⟩',
    '总产量26.0万吨，比上年增长3.0%。',
    '二、畜牧生产。全年生猪出栏18.0万头，比上年增长2.0%；牛出栏1.2万⟨…⟩',
    '羊出栏3.5万只。',
  ].join('\n\n') + '\n';
const half23 = own23.replace('增加1.5万⟨…⟩\n\n总产量', '增加1.5万亩；粮食总产量');
const whole23 = half23.replace('牛出栏1.2万⟨…⟩\n\n羊出栏', '牛出栏1.2万头，比上年增长1.0%；羊出栏');
const article23 = whole23
  .trim()
  .split('\n\n')
  .map((p, i) => (i ? `<p>${p}</p>` : `<h1>${p}</h1>`))
  .join('');
const pages23 = {
  'https://news.example.org/a.html': html22('<p>示例县召开秋收工作会议，部署粮食收购和仓储工作，要求各乡镇做好秋粮收购准备。会议还通报了今年以来的天气情况。</p>'),
  'https://agri.example.gov/report.html': html22(article23),
};
const read23 = [];
const get23 = async (address) => {
  read23.push(address);
  if (!pages23[address]) throw new Error('page_unreachable');
  return { url: address, type: 'text/html', bytes: pages23[address] };
};
const asked23 = [];
const search23 = (found) => async (q) => {
  asked23.push(q);
  return found;
};
const hints23 = { name: '农业报告.pdf', title: '示例县农业发展报告', site: 'agri.example.gov' };
same('r23: a cut is filled from the place in the file that prints the same sentence in full', fillCuts(own23, own23, true), { text: half23, filled: 1, same: true });
const both23 = await fillPrinted(own23, hints23, { get: get23, search: search23(['https://news.example.org/a.html', 'https://agri.example.gov/report.html']) });
same(
  'r23: without an address the page a search names is read, and another document among them is passed over',
  [both23.text === whole23, both23.fill, read23.splice(0), asked23.splice(0).map((q) => [q.name, q.title, q.site, q.lines.includes('牛出栏1.2万'), q.lines.includes(CLIPPED)])],
  [
    true,
    { own: 1, page: 1, left: 0, host: 'agri.example.gov', url: 'https://agri.example.gov/report.html' },
    ['https://news.example.org/a.html', 'https://agri.example.gov/report.html'],
    [['农业报告.pdf', '示例县农业发展报告', 'agri.example.gov', true, false]],
  ],
);
same(
  'r23: the line names the source of each fill',
  [fillNote(both23.fill, 'zh'), fillNote((await fillPrinted(half23, hints23)).fill, 'zh')],
  ['这份 PDF 是打印的网页，行尾被截掉了 2 处：从本文件补全 1 处，从原网页（agri.example.gov）补全 1 处。', '这份 PDF 是打印的网页，行尾被截掉了 1 处，没有补全：PDF 页脚没有完整网址，这次没能联网查找原网页。'],
);
const none23 = await fillPrinted(own23, hints23, { get: get23, search: search23(['https://news.example.org/a.html']) });
const off23 = await fillPrinted(own23, hints23, {
  get: get23,
  search: async () => {
    throw new Error('relay_unavailable');
  },
});
same(
  'r23: no page found, or no search possible: what the file gave is kept, and the line says why the rest is not filled',
  [none23.text === half23, none23.fill, fillNote(none23.fill, 'zh'), off23.fill.why, fillNote(off23.fill, 'zh')],
  [
    true,
    { own: 1, page: 0, left: 1, why: 'not_found' },
    '这份 PDF 是打印的网页，行尾被截掉了 2 处：从本文件补全 1 处；其余 1 处没有补全：PDF 页脚没有完整网址，按标题和开头的文字也没有找到和它对得上的原网页。',
    'no_search',
    '这份 PDF 是打印的网页，行尾被截掉了 2 处：从本文件补全 1 处；其余 1 处没有补全：PDF 页脚没有完整网址，这次没能联网查找原网页。',
  ],
);
read23.splice(0);
const many23 = Array.from({ length: 6 }, (_, i) => `https://news.example.org/${i}.html`);
await fillPrinted(own23, hints23, { get: get23, search: search23([...many23, 'https://agri.example.gov/report.html']) });
same('r23: only the first few candidates are read', read23.splice(0), many23.slice(0, CANDIDATES));
asked23.splice(0);
const again23 = await fillPrinted(own23, hints23, { url: 'https://agri.example.gov/report.html', get: get23, search: search23([]) });
same('r23: the page found before is read again without a search', [again23.text === whole23, asked23.length, read23.splice(0)], [true, 0, ['https://agri.example.gov/report.html']]);
const guard23 = [
  'A行：示例指标甲比上年增长2.0%，其中第一项⟨…⟩\n\n乙项3.0，丙项4.0。\n\nB行：示例指标甲比上年增长2.0%，其中第一项⟨…⟩\n\n乙项3.0，丙项4.0。\n',
  'X：今年示例产量达到10.0万吨，比上年增加1.0万⟨…⟩\n\n总量继续提高。\n\n摘要一：今年示例产量达到10.0万吨，比上年增加1.0万吨，总量继续提高。\n\n摘要二：今年示例产量达到10.0万吨，比上年增加1.0万箱，总量继续提高。\n',
  '比上年增长⟨…⟩\n\n全年合计。\n\n乙地比上年增长5%，全年合计。\n',
  'C段：今年示例产量达到10.0万吨，比上年增加1.0万⟨…⟩\n\n总量继续提高。\n\n今年示例产量达到10.0万吨，比上年增加1.0万吨。\n\n总量继续提高。\n',
];
same(
  'r23: the file fills nothing from a copy cut too, from copies that disagree, from a short phrase, or across a paragraph',
  guard23.map((t) => fillCuts(t, t, true).filled),
  [0, 0, 0, 0],
);
same(
  'r23: the site and title a browser printed when the address is shortened',
  [
    printedSite([page([['2026/5/8 10:30 示例县农业发展报告', 800], ['正文一行', 700], ['https://agri.example.gov/2026/very-long-…/report.html 1/2', 20]])]),
    printedTitle([page([['2026/5/8 10:30 示例县农业发展报告', 800], ['正文一行', 700], ['https://agri.example.gov/2026/very-long-…/report.html 1/2', 20]])]),
    printedSite([page([['正文一行', 700], ['https://agri.exam…/report.html 1/2', 20]])]),
  ],
  ['agri.example.gov', '示例县农业发展报告', undefined],
);
const reply23 = [
  { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: '示例县农业发展报告' } },
  {
    type: 'web_search_tool_result',
    tool_use_id: 's1',
    content: [
      { type: 'web_search_result', url: 'https://news.example.org/a.html', title: 'a' },
      { type: 'web_search_result', url: 'https://agri.example.gov/report.html', title: 'b' },
    ],
  },
  { type: 'text', text: 'https://agri.example.gov/report.html。\nhttps://mirror.example.net/r.html' },
];
same(
  'r23: candidates are the model\'s picks first, then the search results, each once',
  [candidates(reply23), candidates([{ type: 'web_search_tool_result', content: { type: 'web_search_tool_result_error', error_code: 'unavailable' } }]), candidates(null)],
  [['https://agri.example.gov/report.html', 'https://mirror.example.net/r.html', 'https://news.example.org/a.html'], [], []],
);
// With dynamic filtering the search runs from code: the reply also has code execution blocks, the search blocks carry
// the call that made them, and a failed search's content is one error object, not a list.
const filtered23 = [
  { type: 'server_tool_use', id: 'c1', name: 'code_execution', input: { code: 'results = web_search(query)' } },
  { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: '示例县农业发展报告' }, caller: { type: 'code_execution_20260120', tool_id: 'c1' } },
  {
    type: 'web_search_tool_result',
    tool_use_id: 's1',
    caller: { type: 'code_execution_20260120', tool_id: 'c1' },
    content: [{ type: 'web_search_result', url: 'https://agri.example.gov/report.html', title: 'b', encrypted_content: 'x' }],
  },
  { type: 'server_tool_use', id: 's2', name: 'web_search', input: { query: '示例县' }, caller: { type: 'code_execution_20260120', tool_id: 'c1' } },
  { type: 'web_search_tool_result', tool_use_id: 's2', content: { type: 'web_search_tool_result_error', error_code: 'max_uses_exceeded' } },
  { type: 'code_execution_tool_result', tool_use_id: 'c1', content: { type: 'code_execution_result', stdout: 'https://agri.example.gov/report.html', stderr: '', return_code: 0 } },
  { type: 'text', text: '-' },
];
same('r23: a reply of the filtered search, with code blocks and a failed search, gives its results', candidates(filtered23), ['https://agri.example.gov/report.html']);
const body23 = JSON.parse(searchBody({ ...hints23, lines: '示例' }));
same(
  'r23: the search request sends only what the PDF tells of its page, with the web search tool',
  [JSON.parse(body23.messages[0].content), body23.tools.map((x) => [x.type, x.max_uses]), body23.output_config],
  [{ name: '农业报告.pdf', title: '示例县农业发展报告', site: 'agri.example.gov', lines: '示例' }, [['web_search_20260209', 2]], { effort: 'low' }],
);
const urls23 = [];
same(
  'r23: a check made new reads the page its cuts were filled from before, and keeps more filled text',
  [
    await renewedReport({ report: whole23, reportFile: kept20, reportFill: both23.fill }, async (f, url) => (urls23.push(url), { reportText: half23, reportFill: none23.fill })),
    urls23,
  ],
  [{ report: whole23, reportFill: both23.fill }, ['https://agri.example.gov/report.html']],
);

// ---- round 24: a share worked out from a report's own numbers that lands on the edge between two roundings of its
// last place says so, with the numbers the program worked out (made-up figures); "more likely the reading" is said only
// of a number far off.
const edge24 = { value: '17.854%', rounded: '17.9%', reported: '17.8%', step: '17.85%', how: 'half_even' };
same(
  'r24: a number on the edge of rounding: its own label, and a sentence with the numbers',
  [bookReason('book_own_rounding', { boundary: edge24 }, 'zh'), bookReason('book_own_rounding', { boundary: { ...edge24, step: undefined, how: undefined } }, 'zh')?.headline],
  [
    {
      short: '差在取整',
      headline: '按报告里的数算出 17.854%，四舍五入应写 17.9%，报告写 17.8%，只差末位，正好在取整的边界上（先保留到 17.85%，再按“四舍六入五成双”取一位，就是 17.8%），所以不下结论。',
      detail: null,
    },
    '按报告里的数算出 17.854%，四舍五入应写 17.9%，报告写 17.8%，只差末位，正好在取整的边界上，所以不下结论。',
  ],
);
same(
  'r24: within a unit the value is given; only far off is the reading more likely wrong',
  [
    bookReason('book_own_unclear', { near: { value: '17.875%', reported: '17.8%' } }, 'zh')?.headline,
    bookReason('book_own_unclear', { near: { value: '17.875%', reported: '17.8%' } }, 'zh')?.headline.includes('更可能是读法不对'),
    bookReason('book_own_unclear', {}, 'zh')?.headline.includes('更可能是读法不对'),
  ],
  ['按报告里的数算出 17.875%，报告写 17.8%，相差不到末位一个单位，比取整能解释的多一点。这些数是取整后的，口径也可能不同（例如用年末数还是平均数），所以不下结论。', false, true],
);

// ---- round 25: a workbook check: a number typed into its cell with no formula, which nothing in the workbook works
// out, is a figure of the workbook itself (原始数据), not one that needs data from outside. Made-up workbook.
const summary25 = {
  name: '月度汇总',
  rows: [
    ['类别', '数量', '说明', '来源'],
    ['甲类', { f: 'SUM(入库!B2:B3)', v: 30 }, '', ''],
    ['乙类', 0, '按合同约定填写', '仓库盘点表'],
    ['丙类', 12, '', ''],
    ['丁类增幅', '5.0%', '', ''],
  ],
};
const detail25 = { name: '入库', rows: [['类别', '数量'], ['甲类', 10], ['甲类', 20]] };
const [sum25, det25] = await xlsxSheets(withFormulas([summary25, detail25]));
same(
  'r25: an .xlsx says which number cells are formulas and which were typed in',
  [sum25.entered?.slice(1, 4).map((r) => r[1]), det25.entered?.[1]?.[1]],
  [['f', 'v', 'v'], 'v'],
);
const text25 = sheetText(sum25);
const at25 = (line, lit) => {
  const start = text25.indexOf(line) + line.indexOf(lit);
  return { literal: lit, location: { start, end: start + lit.length } };
};
const zero25 = at25('乙类\t0', '0');
const formula25 = at25('甲类\t30', '30');
const typed25 = typedSpans(text25, [sum25, det25]);
const ext25 = (missing) => ({ verdict: 'unresolved', reason_code: 'book_external', book: { missing } });
same(
  'r25: a typed number nothing in the workbook works out is a figure of the workbook; others stay as they are',
  [
    enteredKind({ typed: typed25 }, zero25, ext25('工作簿里没有它的记录')),
    enteredKind({ typed: typed25 }, at25('丙类\t12', '12'), ext25('工作簿里没有它的记录')),
    enteredKind({ typed: typed25 }, formula25, ext25('工作簿里没有它的记录')),
    enteredKind({ typed: typed25 }, zero25, ext25('需要上年的数')),
    enteredKind({ typed: typed25 }, zero25, ext25('缺少汇率')),
    enteredKind({ typed: typed25 }, at25('丁类增幅\t5.0%', '5.0%'), ext25('工作簿里没有它的记录')),
    enteredKind({}, zero25, ext25('工作簿里没有它的记录')),
    enteredKind({ typed: typed25 }, zero25, { verdict: 'unresolved', reason_code: 'book_missing', book: { missing: 'x' } }),
  ],
  ['raw', 'raw', undefined, undefined, undefined, undefined, undefined, undefined],
);
same(
  'r25: a line written the same in two sheets counts a cell as typed only when it is typed in both',
  typedSpans('甲类\t30\n', [sum25, { name: '副本', rows: [['甲类', '30']], entered: [['', 'v']] }]),
  [],
);
same(
  'r25: the sentence says why, with the other words of its row',
  [rowWords(text25, zero25.location.start), enteredNote(rowWords(text25, zero25.location.start), 'zh'), enteredShort('zh')],
  [
    '乙类；按合同约定填写；仓库盘点表',
    '这个数在工作簿里是手填的，没有公式，工作簿里也没有能算出它的明细，只能对照它的原始来源。同一行写着：“乙类；按合同约定填写；仓库盘点表”。',
    '手填的数',
  ],
);
same(
  'r25: it counts as 原始数据, not as needing outside data',
  shownCounts([{ verdict: 'unresolved', finding: { reason_code: 'book_external' }, outside: 'raw' }, { verdict: 'unresolved', finding: { reason_code: 'book_external' } }]),
  { match: 0, mismatch: 0, unresolved: 0, outside: 1, cut: 0, raw: 1, lastyear: 0 },
);
const { buildModel } = await import('../src/lib/model.ts');
const check25 = (typed) => ({
  id: 'c25',
  kind: 'local',
  createdAt: 0,
  title: '编造的工作簿',
  csvName: '编造.xlsx',
  csvSize: 0,
  reportName: '编造.xlsx',
  report: text25,
  csv: '',
  contract: { columns: [], status: 'confirmed' },
  result: { claims: [{ claim_id: 'z', literal: '0', location: zero25.location, sentence: '乙类 0' }], findings: [{ claim_id: 'z', ...ext25('工作簿里没有它的记录'), steps: [], warnings: [] }] },
  valueMatches: {},
  book: [{ name: '入库', headers: ['类别', '数量'], rows: [['甲类', '10']] }],
  bookIds: ['z'],
  ...(typed ? { typed } : {}),
});
same(
  'r25: the page shows a typed number as 原始数据 with the sentence; read without formulas, as before',
  [buildModel(check25(typed25), 'zh').items.map((i) => [shownOf(i), i.short]), buildModel(check25(null), 'zh').items.map((i) => shownOf(i))],
  [[['raw', '手填的数']], ['outside']],
);

const ok = results.every(Boolean);
console.log(ok ? 'REGRESSION_TEST_OK' : 'REGRESSION_TEST_FAIL', results.length);
process.exit(ok ? 0 : 1);
