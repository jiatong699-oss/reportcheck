// Checks which numbers the site leaves out as not figures to check (site/src/lib/noise.ts): parts of dates and
// times, codes and IDs, list numbering. Figures next to them must stay. No network.
//   node --experimental-strip-types --no-warnings site/scripts/noise-test.mjs
import { noiseIds, noiseOf } from '../src/lib/noise.ts';

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  if (!ok) console.log('FAIL', name, detail);
};

/** Kinds for each listed number, found left to right in the text. */
function kinds(text, numbers) {
  let from = 0;
  return numbers.map((n) => {
    const i = text.indexOf(n, from);
    from = i + n.length;
    return noiseOf(text, i, i + n.length);
  });
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const header = '统计期间\t退货 2025-04-01~2026-03-31 | 移除 2025 - 11 - 19 ~ 2026 - 11 - 15 | 数量单位：件';
let k = kinds(header, ['2025', '04', '01', '2026', '03', '31', '2025', '11', '19', '2026', '11', '15']);
check(
  'dates in a table cell, with or without spaces',
  k.every((x) => x === 'date'),
  JSON.stringify(k),
);

const body = '一、买家退货 1,250 件（US/CA 1,240 件 + AU 10 件），占退货 76%，2025年11月退款 88.40 美元，3月份 40 件。';
k = kinds(body, ['1,250', '1,240', '10', '76%', '2025', '11', '88.40', '3', '40']);
check('figures stay, Chinese dates go', same(k, [null, null, null, null, 'date', 'date', null, 'date', null]), JSON.stringify(k));

const en = 'On November 15, 2025 revenue was $480,000, up 12% from Q3 2025; 10:30 call; 11/15/2025 note.';
k = kinds(en, ['15', '2025', '480,000', '12%', '2025', '10', '30', '11', '15', '2025']);
check('English dates and times', same(k, ['date', 'date', null, null, 'date', 'date', 'date', 'date', 'date', 'date']), JSON.stringify(k));

const codes = 'Order 114-1234567-1234567 for ASIN B08XYZ1234, SKU: 10293, #4471, FY2025 total 2,640 units, 12km, ID 9988776655.';
k = kinds(codes, ['114', '1234567', '1234', '10293', '4471', '2025', '2,640', '12', '9988776655']);
check(
  'codes and IDs go, quantities stay',
  same(k, ['code', 'code', 'code', 'code', 'code', 'date', null, null, 'code']),
  JSON.stringify(k),
);

const list = '1. Revenue rose 12%.\n2、订单 1.5 万\n（3）库存 350 件\n1.5 million units\n第 3 条 规定 24 件';
k = kinds(list, ['1', '12%', '2', '1.5', '3', '350', '1.5', '3', '24']);
check('list numbering goes, values stay', same(k, ['list', null, 'list', null, 'list', null, null, 'list', null]), JSON.stringify(k));

const money = '减少 2,026 件，较上年 -11 件；1250 - 10 = 1240；增长 2026 件';
k = kinds(money, ['2,026', '11', '1250', '10', '1240', '2026']);
check(
  'arithmetic and quantities near year-like numbers stay',
  k.every((x) => x === null),
  JSON.stringify(k),
);

const text = '退货 2025-11-15 共 1,250 件';
const s = text.indexOf('2025');
const q = text.indexOf('1,250');
const result = {
  claims: [
    { claim_id: 'c1', location: { start: s, end: s + 4 } },
    { claim_id: 'c2', location: { start: q, end: q + 5 } },
    { claim_id: 'c3', location: { start: s + 5, end: s + 7 } },
  ],
  findings: [
    { claim_id: 'c1', verdict: 'unresolved' },
    { claim_id: 'c2', verdict: 'unresolved' },
    { claim_id: 'c3', verdict: 'mismatch' },
  ],
};
check(
  'only unresolved noise is dropped; a verdict from the rules stays',
  same([...noiseIds(text, result)], ['c1']),
  JSON.stringify([...noiseIds(text, result)]),
);
check('no result, nothing dropped', noiseIds(text, null).size === 0);

// Fiscal and school years (made-up table): a period like a date, not two numbers; a range of amounts stays.
const fiscal = '\t2012-13\t2013/14\t2019–2020\tFY25\tFY 2024/25\n支出\t1288.4\t2000-2500\t2014-17\t2025-11\n';
k = kinds(fiscal, ['2012', '13', '2013', '14', '2019', '2020', 'FY25', '2024', '25', '1288.4', '2000', '2500', '2014', '17']);
check(
  'fiscal years are periods; amounts and ranges stay',
  same(k, ['date', 'date', 'date', 'date', 'date', 'date', 'date', 'date', 'date', null, null, null, null, null]),
  JSON.stringify(k),
);

// A report read as English (made-up): Chinese text touching a number with thousands separators leaves the rules a
// piece of it, "1" of "1,250件" and "705" of "完成4,705". The pieces go; the whole numbers and the others stay.
const glued = '一、买家退货 1,250件（US/CA 1,240件 + AU 10件）\n完成4,705 = 弃置412+清货4,293\t4705\t2,640 units';
const at = (n, from = 0) => glued.indexOf(n, from);
const piece = (n, from) => noiseOf(glued, at(n, from), at(n, from) + n.length);
k = [
  piece('1', at('1,250')),
  piece('1', at('1,240')),
  piece('705', at('4,705')),
  piece('293', at('4,293')),
  piece('1,250'),
  piece('412'),
  piece('4705', at('\t4705')),
  piece('2,640'),
];
check(
  'pieces of a number with thousands separators go',
  same(k, ['part', 'part', 'part', 'part', null, null, null, null]),
  JSON.stringify(k),
);

const ok = results.every(Boolean);
console.log(ok ? 'NOISE_TEST_OK' : 'NOISE_TEST_FAIL', results.length);
process.exit(ok ? 0 : 1);
