// Rehearsal of the SciTab evaluation in a temporary folder, with no key and no cost: 300 made-up items in the
// dataset's shape (markers, spreads, a second header row, claims with and without numbers), the fixed split, and a run
// with scripted replies (the summary picks every number, the agent leaves every number open, so the rules alone
// decide). Checks that every test item is scored, that the rules settle numbers both ways, that the tables add up,
// that the cap stops requests, that a second run is refused, and that the account's usage limit stops the run.
//   node --experimental-strip-types --no-warnings --import ./site/scripts/scitab/register.mjs site/scripts/scitab/run.mjs --rehearse
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { split } from './split.mjs';
import { evaluate, macroF1, requester } from './evaluate.mjs';

const MODELS = ['Alpha', 'Beta', 'Gamma', 'Delta'];
/** A made-up item: a table of models and two scores, and a claim of one of four kinds. */
function made(k) {
  const scores = MODELS.map((_, i) => [(60 + ((k * 7 + i * 13) % 30) + 0.1 * (i + 1)).toFixed(1), (50 + ((k * 3 + i * 11) % 40)).toFixed(1)]);
  const m = k % MODELS.length;
  const kind = k % 4;
  const acc = scores[m][0];
  const claim =
    kind === 0
      ? `${MODELS[m]} reaches an accuracy of ${acc}.`
      : kind === 1
        ? `${MODELS[m]} reaches an accuracy of ${(Number(acc) + 2).toFixed(1)}.`
        : kind === 2
          ? `${MODELS[m]} performs better than ${MODELS[(m + 1) % MODELS.length]} on most settings.`
          : `The improvement of ${MODELS[m]} comes from its larger training corpus.`;
  return {
    paper: 'A made-up paper',
    paper_id: `made-${k}`,
    table_caption: `Table ${1 + (k % 5)}: Made-up results.`,
    table_column_names: ['[BOLD] Model', '[ITALIC] Accuracy', 'F1'],
    table_content_values: MODELS.map((name, i) => [name, i === m ? `[BOLD] ${scores[i][0]}` : scores[i][0], k % 9 === 0 && i === 0 ? '[EMPTY]' : `${scores[i][1]} ± 0.4`]),
    id: `made-${String(k).padStart(4, '0')}`,
    claim,
    label: kind === 0 ? 'supports' : kind === 1 ? 'refutes' : kind === 2 ? 'not enough info' : k % 8 === 3 ? 'supports' : 'not enough info',
    table_id: `table-${k}`,
  };
}

const ok = (answer) => ({ status: 200, data: { stop_reason: 'end_turn', usage: { input_tokens: 1000, output_tokens: 100 }, content: [{ type: 'text', text: JSON.stringify(answer) }] } });
function scripted(body) {
  const sent = JSON.parse(JSON.parse(body).messages[0].content);
  if (sent.task?.startsWith('Summarise')) return ok({ headline: 'A made-up result.', points: ['It compares models.'], columns: [], key: sent.numbers.map((n) => ({ id: n.id, why: 'main' })) });
  return ok({ action: 'unresolved', reason: 'scripted' });
}

export async function rehearse() {
  const problems = [];
  const expect = (good, what) => good || problems.push(what);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-scitab-rehearse-'));
  try {
    const items = Array.from({ length: 300 }, (_, k) => made(k));
    fs.writeFileSync(path.join(dir, 'sci_tab.json'), JSON.stringify(items));
    // 1. no split yet: refused, no request
    let calls = 0;
    const counted = async (body) => (calls++, scripted(body));
    const early = await evaluate(dir, counted, { strict: false, log: () => {} });
    expect(!early.ok && calls === 0, '没有拆分时没有拒绝');
    // 2. the split: fixed, 50 + 200, by label in proportion
    const s = split(items);
    expect(JSON.stringify(s) === JSON.stringify(split(items)), '同一份数据两次拆分不同');
    expect(s.debug.length === 50 && s.test.length === 200 && !s.test.some((id) => s.debug.includes(id)), '拆分大小不对或者重叠');
    fs.writeFileSync(path.join(dir, 'split.json'), JSON.stringify(s));
    // 3. the run
    const out = await evaluate(dir, counted, { strict: false, log: () => {} });
    expect(out.ok, '运行没有完成：' + (out.refused ?? []).join('；'));
    if (out.ok) {
      const rows = out.rows;
      expect(rows.length === 200 && rows.every((r) => r.said && r.gold), '有说法没有结论或标签');
      expect(rows.some((r) => r.said === '一致') && rows.some((r) => r.said === '不一致'), '规则没有给出一致和不一致');
      expect(rows.filter((r) => r.numbers).length > 0 && rows.filter((r) => !r.numbers).length > 0, '含数字和不含数字两组有一组是空的');
      expect(!rows.some((r) => r.gold === '不一致' && r.said === '一致'), '演练里 refutes 被判一致');
      expect(![...out.use.problems.keys()].some((k) => k.startsWith('中转')), '有请求中转会拒绝');
      expect(calls === out.use.requests, '请求次数对不上');
      expect(fs.readdirSync(path.join(dir, 'runs')).some((f) => f.startsWith('results-')), '没有保存逐条结果');
      console.log(out.text, '\n');
    }
    // 4. macro-F1 by hand on four rows
    const f1 = macroF1(
      [
        { gold: '一致', said: '一致' },
        { gold: '一致', said: '待确认' },
        { gold: '不一致', said: '不一致' },
        { gold: '不一致', said: '失败' },
      ],
      ['一致', '不一致'],
    );
    expect(Math.abs(f1 - 66.6667) < 0.01, `macro-F1 算错：${f1}`);
    // 5. the cap, and only once
    calls = 0;
    const capped = await requester(counted, 0.001).send(JSON.stringify({ max_tokens: 1000, messages: [] }), 1000);
    expect(capped.error === 'cap_reached' && calls === 0, '费用上限没有拦住请求');
    const again = await evaluate(dir, counted, { strict: false, log: () => {} });
    expect(!again.ok && again.refused.some((x) => x.includes('运行过')), '第二次运行没有拒绝');
    // 6. the account's usage limit midway: one refused request stops the run, keeps the API's message, and is void
    fs.rmSync(path.join(dir, 'runs'), { recursive: true, force: true });
    calls = 0;
    const limited = async (body) =>
      ++calls > 20 ? { status: 400, data: { type: 'error', error: { type: 'invalid_request_error', message: 'You have reached your specified API usage limits.' } } } : scripted(body);
    const cut = await evaluate(dir, limited, { strict: false, log: () => {} });
    expect(!cut.ok && cut.stopped === 'usage_limit', '用量上限没有中断运行');
    expect(calls === 21, `用量上限之后还在发请求：${calls}`);
    expect(cut.rows.length < 200 && cut.text.includes('作废') && cut.text.includes('usage limits'), '中断没有写进汇总，或者没有留下接口的原话');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  for (const p of problems) console.log('问题：' + p);
  return !problems.length;
}
