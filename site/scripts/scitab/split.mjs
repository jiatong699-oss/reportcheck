// SciTab evaluation (docs/scitab.md), step 1: the fixed split. Items are ordered by SHA-256 of the seed and their id;
// the first 50 are the debug set, which may be read; from the rest, 200 are taken by that order, split across the
// three labels in proportion to the whole file. Writes the ids only, to <dir>/split.json; nothing of an item is printed.
//   node site/scripts/scitab/split.mjs --dir <dir>
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const SEED = 'reportcheck-scitab-2026-12';
export const DEBUG = 50;
export const TEST = 200;
export const LABELS = ['supports', 'refutes', 'not enough info'];
const order = (id) => crypto.createHash('sha256').update(`${SEED}:${id}`).digest('hex');

/** Debug and test ids, from the items' ids and labels alone. */
export function split(items) {
  const sorted = [...items].sort((a, b) => (order(a.id) < order(b.id) ? -1 : 1));
  const debug = sorted.slice(0, DEBUG).map((x) => String(x.id));
  const rest = sorted.slice(DEBUG);
  // Each label's share of the whole file, rounded by largest remainder so the three add up to TEST.
  const counts = LABELS.map((l) => items.filter((x) => x.label === l).length);
  const exact = counts.map((n) => (n * TEST) / items.length);
  const take = exact.map(Math.floor);
  const left = TEST - take.reduce((a, b) => a + b, 0);
  exact
    .map((x, i) => [x - Math.floor(x), i])
    .sort((a, b) => b[0] - a[0])
    .slice(0, left)
    .forEach(([, i]) => take[i]++);
  const test = LABELS.flatMap((l, i) => rest.filter((x) => x.label === l).slice(0, take[i]).map((x) => String(x.id)));
  return { seed: SEED, debug, test, per_label: Object.fromEntries(LABELS.map((l, i) => [l, take[i]])) };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[process.argv.indexOf('--dir') + 1];
  const file = path.join(dir, 'sci_tab.json');
  const items = JSON.parse(fs.readFileSync(file, 'utf8'));
  const out = split(items);
  fs.writeFileSync(path.join(dir, 'split.json'), JSON.stringify(out, null, 1));
  const sha = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  console.log(`${items.length} items (sha256 ${sha.slice(0, 16)}…); debug ${out.debug.length}, test ${out.test.length} ${JSON.stringify(out.per_label)}`);
  console.log('SPLIT_OK');
}
