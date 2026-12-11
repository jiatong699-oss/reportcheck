// Checks the relay (site/worker/index.js) with a fake upstream and an in-memory KV. No network.
//   node site/scripts/relay-test.mjs [request-body.json written by tools/relay_allowlist.py --sample]
// Without an argument it asks tools/relay_allowlist.py for the sample (python on PATH, or $PYTHON).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import worker, { DAILY_USD, PER_VISITOR, shapeProblem } from '../worker/index.js';

function sampleFile() {
  if (process.argv[2]) return process.argv[2];
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'relay-')), 'body.json');
  execFileSync(process.env.PYTHON || 'python', ['-B', path.join(root, 'tools/relay_allowlist.py'), '--sample', file], { stdio: 'inherit' });
  return file;
}
const { agent: sample, question } = JSON.parse(fs.readFileSync(sampleFile(), 'utf8'));
const kv = () => {
  const m = new Map();
  return {
    get: async (k) => m.get(k) ?? null,
    put: async (k, v) => {
      m.set(k, v);
    },
    m,
  };
};
const ctx = { waitUntil: (p) => p };
let upstreamCalls = 0;
const upstream = async () => {
  upstreamCalls++;
  return new Response(JSON.stringify({ stop_reason: 'end_turn', usage: { input_tokens: 3000, output_tokens: 500 }, content: [] }), {
    status: 200,
  });
};
const post = (body, env, ip = '1.2.3.4') =>
  worker.relay(
    new Request('https://x/api/claude', { method: 'POST', body: JSON.stringify(body), headers: { 'cf-connecting-ip': ip } }),
    env,
    ctx,
    upstream,
  );
const results = [];
const check = (name, ok) => {
  results.push([name, ok]);
  if (!ok) console.log('FAIL', name);
};

const env = { ANTHROPIC_API_KEY: 'k', RC_RELAY: kv() };
check('allowed request passes', (await post(sample, env)).status === 200 && upstreamCalls === 1);
check('changed system is refused', (await shapeProblem({ ...sample, system: sample.system + ' ' })) === 'not_allowed');
check(
  'changed schema is refused',
  (await shapeProblem({
    ...sample,
    output_config: { ...sample.output_config, format: { type: 'json_schema', schema: { type: 'object' } } },
  })) === 'not_allowed',
);
check('other model is refused', (await shapeProblem({ ...sample, model: 'other' })) === 'model');
check('extra field is refused', (await shapeProblem({ ...sample, tool_choice: { type: 'auto' } })) === 'unexpected_field');
check('tools cannot be added to another request', (await shapeProblem({ ...sample, tools: question.tools })) === 'format');

// A question is a conversation with tools.
const said = question.messages;
const talk = (messages) => shapeProblem({ ...question, messages });
check('a question with tool results passes', (await shapeProblem(question)) === null && said.length === 3);
check('a first question passes', (await talk(said.slice(0, 1))) === null);
check('a changed tool is refused', (await shapeProblem({ ...question, tools: question.tools.slice(1) })) === 'not_allowed');
check('a conversation may not end with the model', (await talk(said.slice(0, 2))) === 'messages');
check('a conversation has a length limit', (await talk([said[0], ...Array(6).fill(said.slice(1)).flat()])) === 'messages');
check(
  'other content is refused',
  (await talk([{ role: 'user', content: [{ type: 'image' }] }])) === 'messages' &&
    (await talk([said[0], said[1], { role: 'user', content: [{ type: 'document' }] }])) === 'messages' &&
    (await talk([said[0], { role: 'system', content: 'x' }, said[2]])) === 'messages',
);
check('large output is refused', (await shapeProblem({ ...sample, max_tokens: 64000 })) === 'max_tokens');
check(
  'off without key',
  (await worker.relay(new Request('https://x/api/claude'), {}, ctx, upstream).then((r) => r.json())).enabled === false,
);
check(
  'on with key and KV',
  (await worker.relay(new Request('https://x/api/claude'), env, ctx, upstream).then((r) => r.json())).enabled === true,
);
const capped = { ANTHROPIC_API_KEY: 'k', RC_RELAY: kv() };
await capped.RC_RELAY.put('spend:' + new Date().toISOString().slice(0, 10), String(DAILY_USD));
const before = upstreamCalls;
const limited = await post(sample, capped);
check(
  'daily cap stops before calling upstream',
  limited.status === 429 && (await limited.json()).error.type === 'relay_limit' && upstreamCalls === before,
);
const busy = { ANTHROPIC_API_KEY: 'k', RC_RELAY: kv() };
for (let i = 0; i < PER_VISITOR; i++) await post(sample, busy, '9.9.9.9');
check('per-visitor count', (await post(sample, busy, '9.9.9.9')).status === 429 && (await post(sample, busy, '8.8.8.8')).status === 200);
check('spend is recorded', Number([...env.RC_RELAY.m.entries()].find(([k]) => k.startsWith('spend:'))?.[1]) > 0);

// The key check: GET reports the relay off when Anthropic rejects the key, remembers the answer per key,
// and a rejected forward marks the key bad without another check.
const enabled = async (e, up) => (await worker.relay(new Request('https://x/api/claude'), e, ctx, up).then((r) => r.json())).enabled;
let modelChecks = 0;
const rejecting = async (url) => {
  if (String(url).includes('/v1/models')) modelChecks++;
  return new Response(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }), {
    status: 401,
  });
};
const dead = { ANTHROPIC_API_KEY: 'expired', RC_RELAY: kv() };
check('rejected key turns the relay off', (await enabled(dead, rejecting)) === false && modelChecks === 1);
check('key check is remembered', (await enabled(dead, rejecting)) === false && modelChecks === 1);
dead.ANTHROPIC_API_KEY = 'rotated';
check('a new key is checked at once', (await enabled(dead, upstream)) === true);
const forward = { ANTHROPIC_API_KEY: 'k2', RC_RELAY: kv() };
const refused = await worker.relay(
  new Request('https://x/api/claude', { method: 'POST', body: JSON.stringify(sample), headers: { 'cf-connecting-ip': '5.5.5.5' } }),
  forward,
  ctx,
  rejecting,
);
check('upstream 401 is passed on', refused.status === 401 && (await refused.json()).error.type === 'authentication_error');
const checksBefore = modelChecks;
check('upstream 401 marks the key bad', (await enabled(forward, rejecting)) === false && modelChecks === checksBefore);
// A 403 "forbidden" depends on where the request left Cloudflare, not on the key: it must not turn the
// relay off for everyone.
const regional = async () =>
  new Response(JSON.stringify({ error: { type: 'forbidden', message: 'Request not allowed' } }), { status: 403 });
const blocked = { ANTHROPIC_API_KEY: 'k4', RC_RELAY: kv() };
check('403 from the key check keeps the relay on', (await enabled(blocked, regional)) === true);
const passed = await worker.relay(
  new Request('https://x/api/claude', { method: 'POST', body: JSON.stringify(sample), headers: { 'cf-connecting-ip': '6.6.6.6' } }),
  blocked,
  ctx,
  regional,
);
check('upstream 403 is passed on', passed.status === 403 && (await passed.json()).error.type === 'forbidden');
check('upstream 403 leaves the key usable', (await enabled(blocked, upstream)) === true);
const unreachable = { ANTHROPIC_API_KEY: 'k3', RC_RELAY: kv() };
check(
  'no answer from the check keeps the relay on',
  (await enabled(unreachable, async () => {
    throw new Error('offline');
  })) === true,
);
const ok = results.every(([, v]) => v);
console.log(ok ? 'RELAY_TEST_OK' : 'RELAY_TEST_FAIL', results.length);
process.exit(ok ? 0 : 1);
