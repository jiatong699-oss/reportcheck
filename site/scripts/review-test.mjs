// Checks why numbers stay unsettled after the automatic re-check (site/src/lib/review.ts): which ones the report
// leaves unclear, which the data does not cover, how readings read, and how repeats are merged. No network.
//   node --experimental-strip-types --no-warnings site/scripts/review-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bucketOf, describe, groupRepeats, readingsOf } from '../src/lib/review.ts';
import { stepText } from '../src/lib/steps.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  if (!ok) console.log('FAIL', name, detail);
};

// The recorded run on the support-update example tested three readings and submitted the one that agrees.
const recorded = JSON.parse(fs.readFileSync(path.join(here, '..', 'src', 'sample-agent-records.json'), 'utf8'))['support-update'].c3;
const held = { ...recorded, end: 'unresolved', steps: recorded.steps.slice(0, 1) };
const item = (over = {}) => ({
  id: 'c3',
  reported: '1,180',
  verdict: 'unresolved',
  line: 5,
  short: 'Unclear subject',
  finding: { reason_code: 'mapping_ambiguous' },
  ...over,
});

check('a held run with tested readings: the report is unclear', bucketOf(item(), held) === 'unclear');
check('a submitted run settles it', bucketOf(item({ verdict: 'match' }), recorded) === null && bucketOf(item(), recorded) === 'review');
check(
  'a run that found no single row: not in the data',
  bucketOf(item(), { steps: [{ action: { action: 'unresolved', reason: 'no fee column' } }], end: 'unresolved' }) === 'notfound',
);
check(
  'a run that tested only loose readings: not in the data',
  bucketOf(item(), {
    end: 'call_limit',
    steps: [
      {
        action: { action: 'test', mappings: [{ operation: 'value' }] },
        result: { ok: true, results: [{ index: 0, selects_one_row: false }] },
      },
    ],
  }) === 'notfound',
);
check('not re-checked yet: review', bucketOf(item(), undefined) === 'review');

const zh = readingsOf(held, 'zh');
check(
  "readings in the data's own names, agreeing first",
  JSON.stringify(zh.map((r) => [r.text, r.agrees])) ===
    JSON.stringify([
      ['数值 · tickets · Billing · March', true],
      ['数值 · tickets · Technical · March', false],
      ['合计 · tickets · 加总 Billing + Technical · March', false],
    ]),
  JSON.stringify(zh),
);
check('English wording', readingsOf(held, 'en')[0].text === 'value · tickets · Billing · March', readingsOf(held, 'en')[0].text);
check('repeated tests counted once', readingsOf({ ...held, steps: [held.steps[0], held.steps[0]] }, 'zh').length === 3);
check(
  'periods of a change',
  describe(
    { operation: 'pct_change', metric: 'M_A', entity: [], period_a: 'T_A', period_b: 'T_B' },
    { M_A: '销售额', T_A: '2024', T_B: '2025' },
    'zh',
  ) === '增幅 · 销售额 · 2024 → 2025',
);

const items = [
  item({ id: 'a', reported: '14' }),
  item({ id: 'b', reported: '14' }),
  item({ id: 'c', reported: '7' }),
  item({ id: 'd', reported: '14', line: 9 }),
  item({ id: 'e', reported: '14', short: 'Unclear column' }),
];
const groups = groupRepeats(items);
check(
  'same number, paragraph and status merge; others stay apart',
  JSON.stringify(groups.map((g) => [g.lead.id, g.repeats.map((r) => r.id)])) ===
    JSON.stringify([
      ['a', ['b']],
      ['c', []],
      ['d', []],
      ['e', []],
    ]),
  JSON.stringify(groups.map((g) => [g.lead.id, g.repeats.map((r) => r.id)])),
);

// The lines listing what Claude looked up: a lookup that failed never shows a count.
const inChinese = (en, cn) => cn;
const step = (call, result) => stepText(inChinese, (id) => (id === 'c3' ? '1,180' : id), 10, call, result);
check(
  'a listing of the data tables that worked counts them',
  step({ action: 'tables' }, { ok: true, tables: [{ name: '发货明细' }, { name: '退款记录' }] }) === '查看了 2 张数据表',
);
check(
  'a lookup that failed says it was tried',
  step({ action: 'tables' }, { ok: false, error: 'reading_limit_reached_answer_now' }) === '尝试查看数据表' &&
    step({ action: 'evidence', claim_id: 'c3' }, { ok: false, error: 'unknown_claim_id' }) === '尝试查看 1,180 的证据' &&
    step({ action: 'find_value', number: '12.5' }, { ok: false, error: 'invalid_input' }) === '尝试查找等于 12.5 的单元格',
);
check('rows of a named table say which table', step({ action: 'rows', table: '发货明细' }, { ok: true, rows: [1, 2, 3] }) === '读取了「发货明细」的 3 行');

const ok = results.every(Boolean);
console.log(ok ? 'REVIEW_TEST_OK' : 'REVIEW_TEST_FAIL', results.length);
process.exit(ok ? 0 : 1);
