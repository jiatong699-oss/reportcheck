// SciTab evaluation (docs/scitab.md): the 50 debug items, the only ones that may be read, through the site's path with
// scripted replies (no model, no cost): how each converts and what the rules alone give. For tuning the conversion.
//   node --experimental-strip-types --no-warnings --import ./site/scripts/scitab/register.mjs site/scripts/scitab/debug.mjs --dir <dir> [--show N]
import fs from 'node:fs';
import path from 'node:path';
import { checkOne, claimVerdict, convert, hasNumbers, LABELS } from './lib.mjs';

const arg = (k) => process.argv[process.argv.indexOf(k) + 1];
const dir = arg('--dir');
const show = Number(process.argv.includes('--show') ? arg('--show') : 0);
const items = JSON.parse(fs.readFileSync(path.join(dir, 'sci_tab.json'), 'utf8'));
const { debug } = JSON.parse(fs.readFileSync(path.join(dir, 'split.json'), 'utf8'));
const mine = items.filter((x) => debug.includes(String(x.id)));
const ok = (answer) => ({ answer, usage: { input_tokens: 0, output_tokens: 0 } });
/** Scripted replies: the summary picks every number; the agent leaves every number open (the rules alone). */
const sizes = { summary: [], agent: [] };
const send = async (body) => {
  const sent = JSON.parse(JSON.parse(body).messages[0].content);
  (sent.task?.startsWith('Summarise') ? sizes.summary : sizes.agent).push(body.length);
  if (sent.task?.startsWith('Summarise')) return ok({ headline: 'x', points: ['x'], columns: [], key: sent.numbers.map((n) => ({ id: n.id, why: 'x' })) });
  return ok({ action: 'unresolved', reason: 'scripted' });
};
const table = {};
const failures = {};
let numbered = 0;
for (const [k, item] of mine.entries()) {
  const out = await checkOne(item, send);
  const said = claimVerdict({ ...out, failures: [] });
  const gold = LABELS[item.label];
  const has = await hasNumbers(item);
  numbered += has ? 1 : 0;
  table[`${gold} → ${out.failed ? '失败' : said}`] = (table[`${gold} → ${out.failed ? '失败' : said}`] ?? 0) + 1;
  if (out.failed) failures[out.failed] = (failures[out.failed] ?? 0) + 1;
  if (k < show) {
    const { report, csv } = convert(item);
    console.log(`--- ${item.id} ${item.label} · numbers ${has ? 'yes' : 'no'} · rules: ${out.failed ?? out.numbers.join(',')}\n${report}${csv.split('\n').slice(0, 4).join('\n')}`);
  }
}
console.log(`${mine.length} debug items, ${numbered} with numbers`);
console.log('label → rules alone:', JSON.stringify(table, null, 1));
console.log('could not run:', JSON.stringify(failures));
const avg = (xs) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0);
console.log(`requests: ${sizes.summary.length} summaries (${avg(sizes.summary)} chars), ${sizes.agent.length} agent first steps (${avg(sizes.agent)} chars)`);
