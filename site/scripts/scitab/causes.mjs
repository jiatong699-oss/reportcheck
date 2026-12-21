// SciTab evaluation (docs/scitab.md): why the site cannot start on a table, by a fixed rule, as counts only. Each item
// whose default column settings leave no usable metric column gets one cause, the first that applies:
//   一格多值       a cell holding numbers separated by a slash ("12/34/56")
//   纯文字表       fewer than half of the cells after the first column read as one number
//   分节或表头行   a row with text after the first cell but no single number there: a section title, or a second
//                  header row the conversion kept ("EM, F1": a digit in it, so it was not joined to the header)
//   其他           none of the above
// The test set is counted, never shown; --show prints the debug items (the only ones that may be read) with their cause.
//   node --experimental-strip-types --no-warnings --import ./site/scripts/scitab/register.mjs site/scripts/scitab/causes.mjs --dir <dir> [--set debug|test] [--show]
import fs from 'node:fs';
import path from 'node:path';
import { convert, engine, SITE } from './lib.mjs';
import { pathToFileURL } from 'node:url';

const { initialRows, rowInvalid } = await import(pathToFileURL(path.join(SITE, 'src/lib/contract.ts')).href);
const { parseCsv } = await import(pathToFileURL(path.join(SITE, 'src/lib/csv.ts')).href);

const ONE = /^[-+−]?\d[\d,]*\.?\d*%?$|^[-+−]?\.\d+%?$/;

/** The cause for one table, or null when the site can start on it. */
export async function cause(item) {
  const rc = await engine();
  const { csv } = convert(item);
  const draft = JSON.parse(rc.draft_contract(new TextEncoder().encode(csv)));
  if (draft.error) return 'draft';
  const rows = initialRows(draft.ok.contract, csv);
  if (!rows.some(rowInvalid) && rows.some((r) => r.role === 'metric')) return null;
  const table = parseCsv(csv);
  const body = table.rows.map((r) => r.slice(1));
  const cells = body.flat().filter((c) => c !== '');
  const numeric = cells.filter((c) => ONE.test(c)).length;
  if (cells.some((c) => /\d\s*\/\s*\.?\d/.test(c))) return '一格多值';
  if (numeric * 2 < cells.length) return '纯文字表';
  if (body.some((r) => r.some((c) => c !== '') && !r.some((c) => ONE.test(c)))) return '分节或表头行';
  return '其他';
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (k) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : undefined);
  const dir = arg('--dir');
  const set = arg('--set') ?? 'debug';
  const show = process.argv.includes('--show') && set === 'debug';
  const items = JSON.parse(fs.readFileSync(path.join(dir, 'sci_tab.json'), 'utf8'));
  const ids = new Set(JSON.parse(fs.readFileSync(path.join(dir, 'split.json'), 'utf8'))[set].map(String));
  const counts = {};
  let failed = 0;
  for (const item of items.filter((x) => ids.has(String(x.id)))) {
    const c = await cause(item);
    if (!c) continue;
    failed++;
    counts[c] = (counts[c] ?? 0) + 1;
    if (show) console.log(`--- ${item.id} · ${c}\n${convert(item).csv.split('\n').slice(0, 8).join('\n')}`);
  }
  console.log(`${set}: ${ids.size} 条，网站无法开始 ${failed} 条`, JSON.stringify(counts));
}
