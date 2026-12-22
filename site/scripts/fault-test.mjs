// The re-check under injected faults, with the real engine (Pyodide), a scripted model and a virtual clock. No network.
//   npm run engine && node --experimental-strip-types --no-warnings scripts/fault-test.mjs            # assertions
//   … fault-test.mjs --measure                                                                       # tables
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadPyodide } from 'pyodide';
import { attempt, TIMEOUT } from '../src/lib/attempt.ts';
import { recheck, waitsFor } from '../src/lib/recheck.ts';
import { conflicts } from '../src/lib/conflicts.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  if (!ok) console.log('FAIL', name, detail);
};

// ---- the engine and the reports
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'public/engine/manifest.json'), 'utf8'));
const py = await loadPyodide();
py.FS.mkdirTree('/rc/reportcheck');
for (const f of Object.keys(manifest.files)) py.FS.writeFile('/rc/' + f, fs.readFileSync(path.join(root, 'public/engine', f)));
py.FS.writeFile('/rc/reportcheck/realworld.py', fs.readFileSync(path.join(root, '../reportcheck/realworld.py')));
const copy = (from, to) => {
  py.FS.mkdirTree(to);
  for (const e of fs.readdirSync(from, { withFileTypes: true }))
    e.isDirectory()
      ? copy(path.join(from, e.name), `${to}/${e.name}`)
      : py.FS.writeFile(`${to}/${e.name}`, fs.readFileSync(path.join(from, e.name)));
};
copy(path.join(root, '../bench/realworld'), '/rw');
py.runPython("import sys, json; sys.path.insert(0, '/rc'); from reportcheck.realworld import read_case");
const rcweb = py.pyimport('rcweb');
const bytes = (s) => new TextEncoder().encode(s);
const cases = JSON.parse(fs.readFileSync(path.join(root, '../bench/realworld/manifest.json'), 'utf8')).cases.map((c) => {
  const contract = py.runPython(`json.dumps(read_case('/rw', ${JSON.stringify(c.id)})[2])`);
  const read = (f) => fs.readFileSync(path.join(root, '../bench/realworld', c.id, f), 'utf8');
  return { id: c.id, csv: bytes(read('data.csv')), report: bytes(read('report.md')), contract };
});
const open = (c) => {
  const plan = JSON.parse(rcweb.agent_plan(c.csv, c.report, c.contract)).ok.claims;
  const claims = JSON.parse(rcweb.check_report(c.csv, c.report, c.contract)).claims;
  return { claims, queue: plan.filter((x) => !x.blocked).map((x) => x.claim_id) };
};
const engine = {
  labels: async (id) => JSON.parse(rcweb.agent_labels(id)).ok ?? {},
  next: async (id, given, done) => JSON.parse(rcweb.agent_next(id, JSON.stringify(given), JSON.stringify(done))),
};

// ---- a scripted model: tests a few readings, submits one that picks a single row. What it picks depends on the
//      whole request, neighbours included, so a request that differs from the one-by-one run would show.
function model(body) {
  const p = JSON.parse(JSON.parse(body).messages[0].content);
  const h = crypto.createHash('sha256').update(body).digest();
  const col = (role) => p.candidates.filter((c) => c.role === role);
  const hint = p.rule_hint ?? {};
  const metric = hint.metric ?? col('metric')[h[0] % Math.max(1, col('metric').length)]?.ref;
  const pick = (c, k) =>
    hint.filters?.find((r) => c.values.some((v) => v.ref === r)) ?? c.values[(h[1] + k) % Math.max(1, c.values.length)]?.ref;
  if (!metric) return { action: 'unresolved', reason: 'scripted' };
  if (!p.history.length) {
    const reading = (k) => ({
      operation: 'value',
      metric,
      entity: col('entity')
        .map((c) => pick(c, k))
        .filter(Boolean),
      period_a: col('time').map((c) => pick(c, k))[0] ?? null,
      period_b: null,
    });
    return { action: 'test', mappings: [0, 1, 2, 3].map(reading) };
  }
  const { call, result } = p.history.at(-1);
  const hit = (result.results ?? []).find((r) => r.selects_one_row);
  return hit && call.action === 'test'
    ? { action: 'submit', mapping: call.mappings[hit.index] }
    : { action: 'unresolved', reason: 'scripted' };
}

// ---- time and faults
const random = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
class Virtual {
  now = 0;
  timers = [];
  sleep = (ms, signal) =>
    new Promise((resolve) => {
      const t = { at: this.now + ms, resolve };
      this.timers.push(t);
      signal?.addEventListener('abort', () => ((this.timers = this.timers.filter((x) => x !== t)), resolve()), { once: true });
    });
  async drive(work) {
    let done = false;
    const watched = work.finally(() => (done = true));
    for (;;) {
      await new Promise(setImmediate);
      if (done) return watched;
      if (!this.timers.length) continue;
      const t = this.timers.reduce((a, b) => (b.at < a.at ? b : a));
      this.timers = this.timers.filter((x) => x !== t);
      this.now = t.at;
      t.resolve();
    }
  }
}
const USAGE = { input_tokens: 3000, output_tokens: 200 };
/** Kinds of fault in the proportions used for the measurement, and how long each takes to show. */
const FAULTS = [
  [0.4, 'network', 500],
  [0.65, 'overloaded', 300],
  [0.75, 'rate_limited', 200],
  [0.9, 'hang', Infinity],
  [1, 'invalid_json', 2700],
];

/** Before: one number at a time, no time limit, no retry, and any passing fault ends the run. */
const BEFORE = { workers: 1, giveUp: 1, retries: 0 };
const AFTER = {};
async function play(c, { rate = 0, seed = 1, policy = AFTER, faulty, ...rest } = {}) {
  const { claims, queue } = open(c);
  const clock = new Virtual();
  const rnd = random(seed);
  const bodies = [];
  const once = (body) => async (signal) => {
    bodies.push(body);
    // Response times like those of the evaluation: median 2.7 s, 95th percentile 4.7 s.
    const slow = 2700 * Math.exp(0.337 * Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd()));
    const kind = faulty?.(body, bodies.length) ?? (rnd() < rate ? (FAULTS.find(([upTo]) => rnd() <= upTo) ?? FAULTS[0]) : null);
    if (!kind) return clock.sleep(slow, signal).then(() => ({ answer: model(body), usage: USAGE }));
    if (kind[1] === 'hang') return clock.sleep(1e9, signal).then(() => ({ error: 'cancelled' }));
    return clock.sleep(kind[2], signal).then(() => ({ error: kind[1] }));
  };
  const { retries, ...limits } = policy;
  const run = await clock.drive(
    recheck({
      claims,
      queue,
      engine,
      costOf: () => 0,
      limit: Infinity,
      send: (body) => attempt(once(body), { timeout: policy === BEFORE ? 1e8 : TIMEOUT.step, retries, clock }),
      ...limits,
      ...rest,
    }),
  );
  const resolutions = Object.fromEntries(Object.entries(run.episodes).flatMap(([k, e]) => (e.resolution ? [[k, e.resolution]] : [])));
  return { run, queue, claims, bodies, seconds: clock.now / 1000, result: rcweb.agent_finish(JSON.stringify(resolutions)) };
}

const byId = (id) => cases.find((c) => c.id === id);
const ons = byId('ons-cpi-2026-09');

if (process.argv.includes('--measure')) {
  console.log('Time without faults, all numbers the rules leave open (simulated)');
  let before = 0;
  let after = 0;
  for (const c of cases) {
    const a = await play(c, { policy: BEFORE });
    const b = await play(c);
    before += a.seconds;
    after += b.seconds;
    console.log(
      `  ${c.id.padEnd(32)} ${String(a.queue.length).padStart(3)} numbers  ${a.seconds.toFixed(0).padStart(4)} s -> ${b.seconds.toFixed(0).padStart(4)} s  ${(100 * (1 - b.seconds / a.seconds)).toFixed(0)}% less`,
    );
  }
  console.log(`  all ${before.toFixed(0)} s -> ${after.toFixed(0)} s, ${(100 * (1 - after / before)).toFixed(0)}% less`);
  console.log('Numbers that reach a conclusion when a share of the requests fails (20 runs of each report)');
  for (const rate of [0.02, 0.05, 0.1, 0.2]) {
    const n = { before: 0, after: 0, total: 0, whole: 0, wholeBefore: 0, runs: 0 };
    for (const c of cases)
      for (let seed = 1; seed <= 20; seed++) {
        const a = await play(c, { policy: BEFORE, rate, seed });
        const b = await play(c, { rate, seed });
        const got = (x) => x.queue.filter((id) => x.run.episodes[id]).length;
        n.total += a.queue.length;
        n.before += got(a);
        n.after += got(b);
        n.runs++;
        n.wholeBefore += got(a) === a.queue.length;
        n.whole += got(b) === b.queue.length;
      }
    const pct = (x, of) => ((100 * x) / of).toFixed(1) + '%';
    console.log(
      `  ${(100 * rate).toFixed(0).padStart(2)}% fail: numbers ${pct(n.before, n.total)} -> ${pct(n.after, n.total)}   whole reports ${pct(n.wholeBefore, n.runs)} -> ${pct(n.whole, n.runs)}`,
    );
  }
  process.exit(0);
}

// ---- side by side gives exactly what one by one gives
for (const id of ['ons-cpi-2026-09', 'abs-lf-2026-09', 'hk-csd-cpi-2026-09-zh']) {
  const one = await play(byId(id), { workers: 1 });
  const many = await play(byId(id), { seed: 7 });
  check(
    `${id}: same requests`,
    JSON.stringify([...one.bodies].sort()) === JSON.stringify([...many.bodies].sort()),
    `${one.bodies.length} ${many.bodies.length}`,
  );
  check(`${id}: same result`, one.result === many.result);
  check(
    `${id}: some numbers were mapped`,
    Object.values(one.run.episodes).some((e) => e.resolution),
  );
  check(`${id}: every number finished`, many.queue.every((q) => many.run.episodes[q]) && !Object.keys(many.run.failed).length);
}
{
  const { claims, queue } = open(ons);
  const waits = waitsFor(claims, queue);
  const at = Object.fromEntries(claims.map((c) => [c.claim_id, c]));
  const ruled = queue.filter((q) => !at[q].source);
  check(
    'numbers of one sentence wait for each other',
    ruled.every((b, i) => ruled.slice(0, i).every((a) => at[a].context !== at[b].context || waits.get(b).includes(a))),
  );
  check(
    'numbers the rules skipped wait for none',
    ruled.length < queue.length && queue.every((b) => (at[b].source ? !waits.get(b).length : waits.get(b).every((a) => !at[a].source))),
  );
  check(
    'distant numbers do not',
    ruled.some((b, i) => i > 0 && !waits.get(b).length),
  );
}

// ---- faults
const first =
  (kind, ms = 300) =>
  (_, n) =>
    n === 1 ? [1, kind, ms] : null;
for (const kind of ['network', 'overloaded', 'rate_limited', 'hang', 'invalid_json']) {
  const x = await play(ons, { faulty: first(kind) });
  check(`one ${kind} fault is retried`, x.queue.every((q) => x.run.episodes[q]) && !x.run.stopped, JSON.stringify(x.run.failed));
}
{
  const target = open(ons).queue[4];
  const bad = JSON.parse(rcweb.agent_next(target, '[]')).ok.request;
  const x = await play(ons, { faulty: (body) => (body === bad ? [1, 'network', 300] : null) });
  check(
    'a number that keeps failing leaves the others alone',
    Object.keys(x.run.failed).join() === target && !x.run.stopped,
    JSON.stringify(x.run.failed),
  );
  check('… with its reason', x.run.failed[target] === 'network');
  check('… after three tries', x.bodies.filter((b) => b === bad).length === 3);
  const y = await play(ons, { faulty: (body) => (body === bad ? [1, 'hang', 0] : null) });
  check(
    'a request that timed out is sent twice at most',
    y.bodies.filter((b) => b === bad).length === 2 && y.run.failed[target] === 'timeout',
  );
  const z = await play(ons, { faulty: (body) => (body === bad ? [1, 'request_rejected', 300] : null) });
  check('a refused request is not retried', z.bodies.filter((b) => b === bad).length === 1 && z.run.failed[target] === 'request_rejected');
}
{
  const x = await play(ons, { faulty: (_, n) => (n === 6 ? [1, 'no_credit', 200] : null) });
  check(
    'no credit stops at once, with every open number explained',
    x.run.stopped === 'no_credit' && x.bodies.length <= 9 && x.queue.every((q) => x.run.episodes[q] || x.run.failed[q]),
    String(x.bodies.length),
  );
  const y = await play(ons, { faulty: () => [1, 'network', 300] });
  check('offline: gives up after a few numbers', y.run.stopped === 'network' && y.bodies.length <= 3 * 6, String(y.bodies.length));
  check(
    'offline: every number has the reason',
    y.queue.every((q) => y.run.failed[q] === 'network'),
  );
  const z = await play(ons, { limit: 10 });
  check(
    'the request limit of a report holds',
    z.run.stopped === 'request_limit' && z.bodies.length <= 13 && z.queue.every((q) => z.run.episodes[q] || z.run.failed[q]),
    String(z.bodies.length),
  );
}

// ---- the same figure written differently
const exact = (n, d = 1) => ({ numerator: String(n), denominator: String(d) });
const claim = (id, literal, extra = {}) => ({ claim_id: id, literal, ...extra });
const value = (id, n, q, resolution, d = 1, verdict = 'match') => ({
  claim_id: id,
  verdict,
  resolution,
  reported: { exact: exact(n, d) },
  precision: { effective_quantum: exact(...[q].flat()) },
});
const north = {
  operation: 'value',
  metric: 'm',
  filters: [
    { column: 'region', equals: 'val:North' },
    { column: 'q', equals: 'val:Q2' },
  ],
};
const pairs = (claims, findings) =>
  conflicts(claims, findings)
    .map((c) => c.places.map((p) => p.literal).join('/'))
    .join(' ');
check(
  '120 and 125 for the same cell conflict',
  pairs(
    [claim('a', '120'), claim('b', '125')],
    [value('a', 120, 1, north), value('b', 125, 1, { ...north, filters: [...north.filters].reverse() }, 1, 'mismatch')],
  ) === '120/125',
);
check(
  '120 and 1.2 hundred-rounded agree',
  pairs([claim('a', '121'), claim('b', '120')], [value('a', 121, 1, north), value('b', 120, 10, north)]) === '',
);
check(
  'another region is another figure',
  pairs(
    [claim('a', '120'), claim('b', '125')],
    [value('a', 120, 1, north), value('b', 125, 1, { ...north, filters: [north.filters[1]] })],
  ) === '',
);
check(
  'fell by 6% and grew by 6% conflict',
  pairs(
    [claim('a', '6%', { direction: 'decrease' }), claim('b', '6%', { direction: 'increase' })],
    [
      value('a', 6, [1, 100], { operation: 'pct_change', metric: 'm' }, 100),
      value('b', 6, [1, 100], { operation: 'pct_change', metric: 'm' }, 100, 'mismatch'),
    ],
  ) === '6%/6%',
);
check(
  '"about 130" does not contradict 120',
  pairs([claim('a', '120'), claim('b', '130', { approximation: 'approx' })], [value('a', 120, 1, north), value('b', 130, 1, north)]) === '',
);
// Three counts of one sentence (made-up), each agreeing with the data: not the report saying one thing two ways.
check(
  'numbers that each agree with the data do not conflict',
  pairs(
    [claim('a', '6'), claim('b', '6'), claim('c', '58')],
    [value('a', 6, 1, north), value('b', 6, 1, north), value('c', 58, 1, north)],
  ) === '',
);
const book = (id, n, kind, verdict = 'mismatch') => ({
  ...value(id, n, 1, null, 1, verdict),
  book: { kind, add: [{ sign: 'plus', table: 'T', function: 'sum', column: 'x', filters: [] }], divide_by: [] },
});
check(
  'an amount and a change over the same terms are different figures',
  pairs([claim('a', '120'), claim('b', '12')], [book('a', 120, 'amount'), book('b', 12, 'change')]) === '' &&
    pairs([claim('a', '120'), claim('b', '125')], [book('a', 120, 'amount', 'match'), book('b', 125, 'amount')]) === '120/125',
);
check(
  'numbers without a source are left out',
  pairs([claim('a', '120'), claim('b', '125')], [value('a', 120, 1, null), value('b', 125, 1, null)]) === '',
);

const ok = results.every(Boolean);
console.log(ok ? 'FAULT_TEST_OK' : 'FAULT_TEST_FAIL', results.length);
process.exit(ok ? 0 : 1);
