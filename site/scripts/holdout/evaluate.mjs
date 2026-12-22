// The holdout evaluation itself (docs/holdout.md), used by run.mjs and its rehearsal: what must hold before any
// request, a full review of each workbook the way the page runs it, and the aggregate tables.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  BOOK_BATCH, FROZEN, FROZEN_BOOK_VERSION, FROZEN_PATHS, GOLD, REPO, SITE, SOURCES, TYPES,
  engine, enc, keyOf, onList, paths, readCsv, readPicked, readWorkbook, reviewIds, workbooksIn,
} from './lib.mjs';
import { ranAlready } from './inject.mjs';

const site = (p) => import(pathToFileURL(path.join(SITE, p)).href);
const { attempt, TIMEOUT } = await site('src/lib/attempt.ts');
const { converse, Answers } = await site('src/lib/recheck.ts');
const { readableSpans, noiseIds } = await site('src/lib/noise.ts');
const { classify } = await site('src/lib/apierror.ts');
const { shapeProblem } = await site('worker/index.js');

/** USD per token for claude-opus-5-5, as the site counts it; cache reads and writes in case a reply reports them. */
const PRICE = { input: 4e-6, output: 20e-6, cacheWrite: 5e-6, cacheRead: 0.4e-6 };
const WORKBOOKS_AT_ONCE = 3;
const PROTOCOL = 'docs/holdout.md';

/** Replies from a sender process (one JSON line per request in and out), as the other paid scripts use. */
export function senderReply(command) {
  const [cmd, ...args] = JSON.parse(command);
  const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  let seq = 0;
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const r = JSON.parse(line);
    waiting.get(r.id)?.(r);
    waiting.delete(r.id);
  });
  const reply = (body) =>
    new Promise((ok) => {
      const id = ++seq;
      waiting.set(id, ok);
      child.stdin.write(JSON.stringify({ id, body }) + '\n');
    });
  return { reply, close: () => child.stdin.end() };
}

/** The commit the protocol was added in, and whether the frozen paths still equal it. */
export function freezeState() {
  const git = (...a) => spawnSync('git', ['-C', REPO, ...a], { encoding: 'utf8' });
  const base = git('log', '-1', '--format=%h', '--', PROTOCOL).stdout.trim();
  const head = git('rev-parse', '--short', 'HEAD').stdout.trim();
  const lines = (r) => r.stdout.trim().split('\n').filter(Boolean);
  const changed = base ? lines(git('diff', '--name-only', base, '--', PROTOCOL, ...FROZEN_PATHS)) : [];
  const untracked = lines(git('ls-files', '--others', '--exclude-standard', '--', ...FROZEN_PATHS));
  const judged = FROZEN_PATHS.filter((p) => p !== 'site/scripts/holdout');
  const sameJudgment = base ? git('diff', '--quiet', FROZEN, base, '--', ...judged).status === 0 : false;
  const version = Number(/const BOOK_VERSION = (\d+)/.exec(fs.readFileSync(path.join(SITE, 'src/agent.tsx'), 'utf8'))?.[1]);
  const problems = [];
  if (!base) problems.push(`${PROTOCOL} 还没有提交，没有冻结版本`);
  if (base && (changed.length || untracked.length)) problems.push(`冻结的代码在 ${base} 之后改过：${[...changed, ...untracked].join('、')}`);
  if (base && !sameJudgment) problems.push(`判定代码和 ${FROZEN} 不同`);
  if (version !== FROZEN_BOOK_VERSION) problems.push(`BOOK_VERSION 是 ${version}，协议写的是 ${FROZEN_BOOK_VERSION}`);
  return { base, head, version, problems };
}

/** The workbooks to check, each with its gold labels by key; and what stops the run before any request. */
export async function load(dir) {
  const p = paths(dir);
  const problems = [];
  if (ranAlready(dir)) problems.push('评测已经运行过一次（runs 里有结果），按协议不再运行');
  const files = workbooksIn(p.real);
  if (!files.length) problems.push('real 里没有工作簿');
  // A and B check the numbers on the list fixed before labelling; it must still match the workbooks.
  const { picked, problems: listed } = readPicked(dir, files);
  problems.push(...listed);
  const gold = fs.existsSync(p.labels) ? new Map(readCsv(p.labels).map((r) => [keyOf(r['工作簿'], r['表'], r['单元格']), r['金标']])) : null;
  if (!gold) problems.push('没有 labels.csv，先运行准备脚本并填金标');
  const injected = fs.existsSync(p.injected) ? JSON.parse(fs.readFileSync(p.injected, 'utf8')).injections : null;
  if (!injected) problems.push('没有 injected.json，先运行注入脚本');
  const synthFiles = workbooksIn(p.synth);
  const synthGold = fs.existsSync(p.synthLabels)
    ? new Map(readCsv(p.synthLabels).map((r) => [keyOf(r['工作簿'], r['表'], r['单元格']), { gold: r['金标'], type: r['错误类型'] || undefined }]))
    : null;
  if (!synthGold || !synthFiles.length) problems.push('没有合成工作簿或它们的金标，先运行合成脚本');
  const jobs = [];
  let missing = 0;
  let wrong = 0;
  const label = (g) => {
    if (!g) missing++;
    else if (!GOLD.includes(g)) wrong++;
  };
  for (const f of files) {
    const bytes = fs.readFileSync(path.join(p.real, f));
    const book = await readWorkbook(bytes, f);
    const entry = picked?.get(f);
    const list = entry ? onList(book, entry) : null;
    if (entry && !list) problems.push(`${f}：名单里有的数在工作簿里找不到了，请重新定名单`);
    const labels = new Map();
    for (const n of (list ?? []).filter((x) => !x.blocked)) {
      const g = gold?.get(n.key) ?? '';
      label(g);
      labels.set(n.key, { gold: g });
    }
    const keys = (entry?.numbers ?? []).map((x) => keyOf(f, x.sheet, x.address));
    jobs.push({ source: 'real', name: f, bytes, injections: [], labels, keys });
    const mine = (injected ?? []).filter((x) => x.workbook === f);
    if (!mine.length) continue;
    if (mine.some((x) => !keys.includes(keyOf(f, x.sheet, x.address)))) problems.push(`${f}：注入处不在名单里，请重新运行注入脚本`);
    const changedBook = await readWorkbook(bytes, f, mine).catch((e) => (problems.push(e.message), null));
    if (entry && changedBook && !onList(changedBook, entry)) problems.push(`${f}：注入之后名单里有的数找不到了，请重新运行注入脚本`);
    if (mine.some((x) => labels.get(keyOf(f, x.sheet, x.address))?.gold !== '一致')) problems.push(`${f}：注入处的金标已不是「一致」（注入之后改过标注？），请重新运行注入脚本`);
    const changed = new Map([...labels].map(([k, v]) => [k, { ...v }]));
    for (const x of mine) changed.set(keyOf(f, x.sheet, x.address), { gold: '不一致', type: x.type });
    jobs.push({ source: 'injected', name: f, bytes, injections: mine, labels: changed, keys });
  }
  const lost = new Set((injected ?? []).map((x) => x.workbook).filter((w) => !files.includes(w)));
  if (lost.size) problems.push(`注入记录里的工作簿不在 real 里了：${[...lost].join('、')}`);
  for (const f of synthFiles) {
    const bytes = fs.readFileSync(path.join(p.synth, f));
    const book = await readWorkbook(bytes, f);
    const labels = new Map();
    for (const n of book.numbers.filter((x) => !x.blocked)) {
      const g = synthGold?.get(n.key);
      label(g?.gold);
      labels.set(n.key, g ?? { gold: '' });
    }
    jobs.push({ source: 'synth', name: f, bytes, injections: [], labels });
  }
  if (missing) problems.push(`有 ${missing} 个数还没有金标，填全之前不计分`);
  if (wrong) problems.push(`有 ${wrong} 个金标写的不是 一致 / 不一致 / 待确认`);
  return { jobs, problems };
}

/** Requests through `reply` (a body in, { status, data } out), with the site's retries and a dollar cap that counts
 *  the most a request could cost before it is sent. */
export function requester(reply, cap) {
  const use = { requests: 0, input: 0, output: 0, dollars: 0, reserved: 0, problems: new Map() };
  const note = (p) => use.problems.set(p, (use.problems.get(p) ?? 0) + 1);
  const once = async (body) => {
    const request = JSON.parse(body);
    const worst = body.length * PRICE.input + request.max_tokens * PRICE.output;
    if (use.dollars + use.reserved + worst > cap) {
      note(`达到本次上限 $${cap}（这次运行自己的上限，不是账户余额）`);
      return { error: 'cap_reached' };
    }
    const refused = await shapeProblem(request);
    if (refused) note('中转会拒绝：' + refused);
    use.reserved += worst;
    let r;
    try {
      r = await reply(body);
    } finally {
      use.reserved -= worst;
    }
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
      const code = r.status === 0 ? 'network' : classify(r.status, r.data?.error, false).code;
      note(`接口错误 ${r.status || '网络'}`);
      return { error: code };
    }
    if (r.data.stop_reason !== 'end_turn') return { error: r.data.stop_reason === 'refusal' ? 'refused' : 'incomplete', usage: u };
    try {
      return { answer: JSON.parse(r.data.content.filter((b) => b.type === 'text').map((b) => b.text).join('')), usage: u };
    } catch {
      return { error: 'invalid_json', usage: u };
    }
  };
  return { send: (body) => attempt(() => once(body), { timeout: TIMEOUT.whole }), use };
}

/** One workbook through a full review, as the page runs it. */
async function review(job, send) {
  const t0 = Date.now();
  const rc = await engine();
  const book = await readWorkbook(job.bytes, job.name, job.injections);
  const out = { source: job.source, name: job.name, found: !!book.result, listed: book.numbers.length, scored: [], failures: [] };
  if (!book.result) return { ...out, seconds: 0 };
  let result = book.result;
  const answers = new Answers();
  let chosen;
  if (job.keys) {
    // A and B: the numbers on the list fixed before labelling, in its order (the pick step asked for the summary).
    const byKey = new Map(book.numbers.map((n) => [n.key, n.id]));
    chosen = job.keys.map((k) => byKey.get(k));
  } else {
    // C: the summary first, as the page asks for it; its key numbers are checked first.
    const noise = noiseIds(book.text, result);
    const shown = result.claims.map((c) => c.claim_id).filter((id) => !noise.has(id));
    const tables = JSON.stringify(book.tables.map((t) => ({ name: t.name, columns: t.headers })));
    const summary = await converse(
      (given) => JSON.parse(rc.summary_next(enc(book.text), JSON.stringify(result), JSON.stringify(shown), JSON.stringify(given), tables)),
      send,
      answers,
    );
    if (summary.error) out.failures.push('摘要：' + summary.error);
    chosen = reviewIds(book, summary.error ? [] : (summary.value.summary.key ?? []).map((k) => k.id));
  }
  const open = new Set(result.findings.filter((f) => f.reason_code === 'book_pending').map((f) => f.claim_id));
  const ids = chosen.filter((id) => open.has(id));
  const spans = readableSpans(book.text);
  for (let at = 0; at < ids.length; at += BOOK_BATCH) {
    const batch = ids.slice(at, at + BOOK_BATCH);
    const step = await converse(
      (given) => JSON.parse(rc.book_next(enc(book.text), JSON.stringify(result), JSON.stringify(book.tables), JSON.stringify(batch), spans, JSON.stringify(given))),
      send,
      answers,
    );
    // The page stops at the first failed request; the numbers left are not checked.
    if (step.error) {
      out.failures.push('核对：' + step.error);
      break;
    }
    result = step.value.result;
  }
  const byId = new Map(book.numbers.map((n) => [n.id, n]));
  for (const id of chosen) {
    const n = byId.get(id);
    if (!n || n.blocked) continue;
    const f = result.findings.find((x) => x.claim_id === id);
    const said = !f || f.reason_code === 'book_pending' ? '失败' : { match: '一致', mismatch: '不一致' }[f.verdict] ?? '待确认';
    const { gold, type } = job.labels.get(n.key) ?? { gold: '' };
    out.scored.push({ key: n.key, gold, type, said, reason: f?.reason_code ?? null });
  }
  out.blocked = book.numbers.filter((n) => n.blocked).length;
  out.overCap = book.numbers.length - out.blocked - out.scored.length;
  out.injectedLeft = job.injections.filter((x) => !out.scored.some((s) => s.key === keyOf(job.name, x.sheet, x.address))).length;
  out.seconds = (Date.now() - t0) / 1000;
  return out;
}

const pct = (k, n) => (n ? `${((100 * k) / n).toFixed(1)}%` : '—');
const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

/** The aggregate tables. Nothing per number. */
export function report(reviews, use, freeze, wall) {
  const all = reviews.flatMap((r) => r.scored.map((s) => ({ ...s, source: r.source })));
  const right = (xs) => xs.filter((s) => s.said === s.gold).length;
  const count = (xs, said) => xs.filter((s) => s.said === said).length;
  const lines = [];
  lines.push(`# 工作簿核对留出评测：结果`);
  lines.push(`冻结版本 ${freeze.base || '（未提交）'}（判定代码同 ${FROZEN}），BOOK_VERSION ${freeze.version}；运行时 HEAD ${freeze.head}。`);
  lines.push('');
  lines.push('## 端到端（主指标）');
  const groups = [...Object.keys(SOURCES).map((k) => [SOURCES[k], all.filter((s) => s.source === k)]), ['合计', all]];
  lines.push(table(['来源', '计分', '正确', '正确率', '判待确认', '技术失败'], groups.map(([name, xs]) => [name, xs.length, right(xs), pct(right(xs), xs.length), count(xs, '待确认'), count(xs, '失败')])));
  lines.push('');
  lines.push('## 注入的错误（B 的注入处和 C 的错误）');
  const planted = all.filter((s) => s.type);
  const typeRows = [...TYPES.map((t) => [t, planted.filter((s) => s.type === t)]), ['合计', planted]].filter(([, xs]) => xs.length);
  lines.push(table(['错误类型', '数量', '判不一致（检出）', '判待确认', '判一致', '技术失败'], typeRows.map(([t, xs]) => [t, xs.length, `${count(xs, '不一致')}（${pct(count(xs, '不一致'), xs.length)}）`, count(xs, '待确认'), count(xs, '一致'), count(xs, '失败')])));
  lines.push('');
  lines.push(`注入错误被判为一致：${count(planted, '一致')} / ${planted.length}`);
  lines.push(`检出率：${pct(count(planted, '不一致'), planted.length)}`);
  for (const k of ['injected', 'synth']) {
    const xs = planted.filter((s) => s.source === k);
    if (xs.length) lines.push(`  ${SOURCES[k]}：检出 ${count(xs, '不一致')} / ${xs.length}，判为一致 ${count(xs, '一致')}`);
  }
  lines.push('');
  lines.push('## 金标为一致的数');
  const agree = all.filter((s) => s.gold === '一致');
  lines.push(table(['来源', '数量', '误报为不一致', '误报比例', '判待确认'], [...Object.keys(SOURCES).map((k) => [SOURCES[k], agree.filter((s) => s.source === k)]), ['合计', agree]].map(([name, xs]) => [name, xs.length, count(xs, '不一致'), pct(count(xs, '不一致'), xs.length), count(xs, '待确认')])));
  lines.push('');
  lines.push(`待确认占比：${pct(count(all, '待确认'), all.length)}（技术失败另计：${count(all, '失败')}）`);
  lines.push('');
  lines.push('## 覆盖率（不计入正确率）');
  const cover = Object.keys(SOURCES).map((k) => {
    const rs = reviews.filter((r) => r.source === k);
    const sum = (f) => rs.reduce((a, r) => a + (f(r) ?? 0), 0);
    return [SOURCES[k], `${rs.filter((r) => r.found).length} / ${rs.length}`, sum((r) => r.listed), sum((r) => r.scored.length), pct(sum((r) => r.scored.length), sum((r) => r.listed)), sum((r) => r.blocked), sum((r) => r.overCap)];
  });
  lines.push(table(['来源', '自动找到汇总表的工作簿', '汇总表上的数', '核对并计分', '覆盖率', '规则不核对', '超过上限未核'], cover));
  const left = reviews.reduce((a, r) => a + (r.injectedLeft ?? 0), 0);
  if (left) lines.push(`注入处没有被核对（不计分）：${left}`);
  lines.push('');
  lines.push('## 费用和耗时');
  const secs = reviews.filter((r) => r.found).map((r) => r.seconds).sort((a, b) => a - b);
  const median = secs.length ? secs[Math.floor((secs.length - 1) / 2)] : 0;
  lines.push(`模型请求 ${use.requests} 次，输入 ${use.input} tokens，输出 ${use.output} tokens，约 $${use.dollars.toFixed(2)}（claude-opus-5-5，每百万输入 $4、输出 $20）。`);
  lines.push(`每个工作簿从开始到核对完：中位 ${median.toFixed(0)} 秒，最长 ${(secs.at(-1) ?? 0).toFixed(0)} 秒；同时跑 ${WORKBOOKS_AT_ONCE} 个工作簿，总共 ${(wall / 60).toFixed(1)} 分钟。`);
  const failures = new Map();
  for (const r of reviews) for (const f of r.failures) failures.set(f, (failures.get(f) ?? 0) + 1);
  for (const [p, n] of [...failures, ...use.problems]) lines.push(`技术问题：${p}（${n} 次）`);
  return { text: lines.join('\n'), scored: all.length };
}

/** The whole evaluation on a folder. `reply` answers one request body; `strict` refuses when the code is not frozen. */
export async function evaluate(dir, reply, { cap = 5, strict = true, log = console.log } = {}) {
  const freeze = freezeState();
  const { jobs, problems } = await load(dir);
  if (strict) problems.unshift(...freeze.problems);
  if (problems.length) {
    for (const p of problems) log('不能运行：' + p);
    return { ok: false, refused: problems };
  }
  const p = paths(dir);
  fs.mkdirSync(p.runs, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const earlier = fs.readdirSync(p.runs).filter((f) => f.startsWith('started-')).length;
  fs.writeFileSync(path.join(p.runs, `started-${stamp}.json`), JSON.stringify({ base: freeze.base, head: freeze.head, cap }));
  const { send, use } = requester(reply, cap);
  const t0 = Date.now();
  const reviews = [];
  const queue = [...jobs];
  await Promise.all(
    Array.from({ length: WORKBOOKS_AT_ONCE }, async () => {
      for (let job = queue.shift(); job; job = queue.shift()) reviews.push(await review(job, send));
    }),
  );
  const order = (r) => jobs.findIndex((j) => j.name === r.name && j.source === r.source);
  reviews.sort((a, b) => order(a) - order(b));
  const out = report(reviews, use, freeze, (Date.now() - t0) / 1000);
  const text = out.text + (earlier ? `\n此前开始过 ${earlier} 次没有完成的运行。` : '');
  fs.writeFileSync(path.join(p.runs, `results-${stamp}.json`), JSON.stringify({ freeze, cap, use: { ...use, problems: [...use.problems] }, reviews }, null, 1));
  fs.writeFileSync(path.join(p.runs, `summary-${stamp}.md`), text + '\n');
  log(text);
  return { ok: true, reviews, use, text };
}
