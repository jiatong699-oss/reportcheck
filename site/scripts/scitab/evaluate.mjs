// SciTab evaluation (docs/scitab.md): the freeze check, the requests with their cap, one check per test item, and
// the aggregate tables. Used by run.mjs and its rehearsal.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { checkOne, claimVerdict, hasNumbers, LABELS, REPO, SITE } from './lib.mjs';

const site = (p) => import(pathToFileURL(path.join(SITE, p)).href);
const { attempt, FATAL } = await site('src/lib/attempt.ts');
const { classify } = await site('src/lib/apierror.ts');
const { shapeProblem } = await site('worker/index.js');

/** The judgment code this evaluation is frozen at, and the paths that must equal the commit of the protocol. */
export const FROZEN = 'a8aa34b';
export const BOOK_VERSION = 11;
const PROTOCOL = 'docs/scitab.md';
const FROZEN_PATHS = ['reportcheck', 'site/engine-py', 'site/src/lib', 'site/src/agent.tsx', 'site/scripts/scitab'];
const PRICE = { input: 4e-6, output: 20e-6, cacheWrite: 5e-6, cacheRead: 0.4e-6 };
const CLASSES = ['一致', '不一致', '待确认'];

export function freezeState() {
  const git = (...a) => spawnSync('git', ['-C', REPO, ...a], { encoding: 'utf8' });
  const lines = (r) => r.stdout.trim().split('\n').filter(Boolean);
  const base = git('log', '-1', '--format=%h', '--', PROTOCOL).stdout.trim();
  const head = git('rev-parse', '--short', 'HEAD').stdout.trim();
  const changed = base ? lines(git('diff', '--name-only', base, '--', PROTOCOL, ...FROZEN_PATHS)) : [];
  const untracked = lines(git('ls-files', '--others', '--exclude-standard', '--', ...FROZEN_PATHS));
  const judged = FROZEN_PATHS.filter((p) => p !== 'site/scripts/scitab');
  const same = base ? git('diff', '--quiet', FROZEN, base, '--', ...judged).status === 0 : false;
  const problems = [];
  if (!base) problems.push(`${PROTOCOL} 还没有提交，没有冻结版本`);
  if (base && (changed.length || untracked.length)) problems.push(`冻结的代码在 ${base} 之后改过：${[...changed, ...untracked].join('、')}`);
  if (base && !same) problems.push(`判定代码和 ${FROZEN} 不同`);
  return { base, head, problems };
}

/** Requests through `reply`, with the site's retries, and a dollar cap that counts the most a request could cost. An
 *  error every later request would hit too (the key, the account's usage limit or credit) stops all requests, as it
 *  stops the page; the API's own error type and message are kept with the count. */
export function requester(reply, cap) {
  const use = { requests: 0, input: 0, output: 0, dollars: 0, problems: new Map(), stopped: null };
  const note = (p) => use.problems.set(p, (use.problems.get(p) ?? 0) + 1);
  const once = async (body) => {
    if (use.stopped) return { error: use.stopped };
    const request = JSON.parse(body);
    const worst = body.length * PRICE.input + request.max_tokens * PRICE.output;
    if (use.dollars + worst > cap) {
      note(`达到本次上限 $${cap}（这次运行自己的上限，不是账户余额）`);
      return { error: 'cap_reached' };
    }
    const refused = await shapeProblem(request);
    if (refused) note('中转会拒绝：' + refused);
    const r = await reply(body);
    use.requests++;
    const u = r.data?.usage;
    use.input += (u?.input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0);
    use.output += u?.output_tokens ?? 0;
    use.dollars += u
      ? u.input_tokens * PRICE.input + u.output_tokens * PRICE.output + (u.cache_creation_input_tokens ?? 0) * PRICE.cacheWrite + (u.cache_read_input_tokens ?? 0) * PRICE.cacheRead
      : r.status === 200
        ? worst
        : 0;
    if (r.status !== 200) {
      const e = r.data?.error;
      const said = [e?.type, typeof e?.message === 'string' ? e.message.slice(0, 200) : ''].filter(Boolean).join(': ');
      note(`接口错误 ${r.status || '网络'}${said ? '：' + said : ''}`);
      const code = r.status === 0 ? 'network' : classify(r.status, e, false).code;
      if (FATAL.has(code)) use.stopped = code;
      return { error: code };
    }
    if (r.data.stop_reason !== 'end_turn') return { error: r.data.stop_reason === 'refusal' ? 'refused' : 'incomplete', usage: u };
    try {
      return { answer: JSON.parse(r.data.content.filter((b) => b.type === 'text').map((b) => b.text).join('')), usage: u };
    } catch {
      return { error: 'invalid_json', usage: u };
    }
  };
  return { send: (body, timeout) => attempt(() => once(body), { timeout }), use };
}

const pct = (k, n) => (n ? `${((100 * k) / n).toFixed(1)}%` : '—');
const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

/** Macro-F1 over the given classes; a prediction outside them (待确认 in the two-class setting, a failure) is wrong. A
 *  class neither labelled nor predicted in the rows is left out of the average. */
export function macroF1(rows, classes) {
  const present = classes.filter((c) => rows.some((r) => r.gold === c || r.said === c));
  if (!present.length) return 0;
  const f1 = present.map((c) => {
    const tp = rows.filter((r) => r.gold === c && r.said === c).length;
    const predicted = rows.filter((r) => r.said === c).length;
    const actual = rows.filter((r) => r.gold === c).length;
    const p = predicted ? tp / predicted : 0;
    const q = actual ? tp / actual : 0;
    return p + q ? (2 * p * q) / (p + q) : 0;
  });
  return (100 * f1.reduce((a, b) => a + b, 0)) / present.length;
}

/** The aggregate tables, for the claims with numbers (the main group) and for all. */
export function report(rows, use, freeze, seconds) {
  const out = [];
  out.push('# SciTab：结果');
  out.push(`冻结版本 ${freeze.base || '（未提交）'}（判定代码同 ${FROZEN}，BOOK_VERSION ${BOOK_VERSION}）；运行时 HEAD ${freeze.head}。`);
  for (const [name, xs] of [
    ['含数字的说法（主指标）', rows.filter((r) => r.numbers)],
    ['不含数字的说法', rows.filter((r) => !r.numbers)],
    ['全部', rows],
  ]) {
    const n = xs.length;
    const right = xs.filter((r) => r.said === r.gold).length;
    const count = (gold, said) => xs.filter((r) => r.gold === gold && r.said === said).length;
    const two = xs.filter((r) => r.gold !== '待确认');
    out.push('', `## ${name}：${n} 条`);
    out.push(`三类正确率 ${pct(right, n)}（${right}/${n}）；三类 macro-F1 ${n ? macroF1(xs, CLASSES).toFixed(2) : '—'}；两类 macro-F1（只算 supports、refutes 两类说法）${two.length ? macroF1(two, ['一致', '不一致']).toFixed(2) : '—'}`);
    out.push(table(['标签 \\ 网站结论', '一致', '不一致', '待确认', '技术失败'], CLASSES.map((g) => [`${g}（${Object.keys(LABELS).find((k) => LABELS[k] === g)}）`, count(g, '一致'), count(g, '不一致'), count(g, '待确认'), count(g, '失败')])));
    out.push(`refutes 被判一致：${count('不一致', '一致')}；supports 被判不一致：${count('一致', '不一致')}`);
    out.push(`待确认占比 ${pct(xs.filter((r) => r.said === '待确认').length, n)}；网站给出结论（一致或不一致）${pct(xs.filter((r) => r.said === '一致' || r.said === '不一致').length, n)}；技术失败 ${xs.filter((r) => r.said === '失败').length}（其中网站无法开始 ${xs.filter((r) => r.failed === 'columns').length}）`);
  }
  out.push('', '## 费用和耗时');
  out.push(`模型请求 ${use.requests} 次，输入 ${use.input} tokens，输出 ${use.output} tokens，约 $${use.dollars.toFixed(2)}；总共 ${(seconds / 60).toFixed(1)} 分钟。`);
  for (const [p, k] of use.problems) out.push(`技术问题：${p}（${k} 次）`);
  if (use.stopped) out.push(`中断：${use.stopped}，之后的请求都不会成功，运行停在第 ${rows.length} 条。这次结果作废。`);
  return out.join('\n');
}

/** The test items checked once, in the order of the split, and scored. */
export async function evaluate(dir, reply, { cap = 15, strict = true, log = console.log } = {}) {
  const freeze = freezeState();
  const runs = path.join(dir, 'runs');
  const problems = strict ? [...freeze.problems] : [];
  if (fs.existsSync(runs) && fs.readdirSync(runs).some((f) => f.startsWith('results-'))) problems.push('已经运行过一次（runs 里有结果），按协议不再运行');
  if (!fs.existsSync(path.join(dir, 'split.json'))) problems.push('没有 split.json，先运行拆分');
  if (problems.length) {
    for (const p of problems) log('不能运行：' + p);
    return { ok: false, refused: problems };
  }
  const items = JSON.parse(fs.readFileSync(path.join(dir, 'sci_tab.json'), 'utf8'));
  const { test } = JSON.parse(fs.readFileSync(path.join(dir, 'split.json'), 'utf8'));
  const byId = new Map(items.map((x) => [String(x.id), x]));
  fs.mkdirSync(runs, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  fs.writeFileSync(path.join(runs, `started-${stamp}.json`), JSON.stringify({ base: freeze.base, head: freeze.head, cap }));
  const { send, use } = requester(reply, cap);
  const t0 = Date.now();
  const rows = [];
  // One at a time: the engine keeps one agent task at once, as the page does.
  for (const id of test) {
    const item = byId.get(id);
    const out = await checkOne(item, send);
    rows.push({ id, gold: LABELS[item.label], said: claimVerdict(out), numbers: await hasNumbers(item), failed: out.failed ?? null, failures: out.failures ?? [] });
    if (use.stopped) break;
  }
  const text = report(rows, use, freeze, (Date.now() - t0) / 1000);
  fs.writeFileSync(path.join(runs, `results-${stamp}.json`), JSON.stringify({ freeze, cap, use: { ...use, problems: [...use.problems] }, rows }, null, 1));
  fs.writeFileSync(path.join(runs, `summary-${stamp}.md`), text + '\n');
  log(text);
  return { ok: !use.stopped, stopped: use.stopped, rows, use, text };
}
