// SciTab evaluation (docs/scitab.md): an item as the site gets it (the claim as the report, the table as one CSV), and
// one check of it the way the site checks a report against one table. The site's own modules do the work; this file
// converts the item, drives the steps the page drives, and turns the numbers' verdicts into one for the claim.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const REPO = path.dirname(SITE);
const site = (p) => import(pathToFileURL(path.join(SITE, p)).href);
const { toCsv } = await site('src/lib/xlsx.ts');
const { initialRows, buildContract, rowInvalid } = await site('src/lib/contract.ts');
const { noiseIds } = await site('src/lib/noise.ts');
const { converse, recheck, Answers } = await site('src/lib/recheck.ts');
const { attempt, TIMEOUT } = await site('src/lib/attempt.ts');

/** The SciTab labels and the site's verdicts they stand for. */
export const LABELS = { supports: '一致', refutes: '不一致', 'not enough info': '待确认' };
export const VERDICTS = ['一致', '不一致', '待确认', '失败'];

// ---- the item as files
/** Text without the dataset's markers: [BOLD], [ITALIC], [URL] and <bold>/<italic> tags dropped, [EMPTY] empty,
 *  non-breaking and thin spaces as spaces. */
export const clean = (s) =>
  String(s ?? '')
    .replace(/\[(?:BOLD|ITALIC|URL|EMPTY)\]|<\/?(?:bold|italic)>/g, '')
    .replace(/[\u00a0\u2009\u202f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** A table cell: cleaned, a value with its spread ("71.0 ± 1.2", "68.3 (± 0.9)") as the value, "65." as 65, and a
 *  lone dash as empty. Anything else is kept as written. */
export function cell(s) {
  const c = clean(s);
  const spread = /^([-+\u2212]?\d*\.?\d+%?)\s*\(?\s*\u00b1\s*\d*\.?\d+\s*\)?$/.exec(c);
  if (spread) return spread[1];
  if (/^[-+\u2212]?\d+\.$/.test(c)) return c.slice(0, -1);
  return /^[\u2013\u2014-]$/.test(c) ? '' : c;
}

/** The claim as the report, the table as a CSV: column names cleaned, empty ones named by position, repeated ones
 *  numbered; every row as wide as the header. The caption is not part of the report (see the protocol). */
export function convert(item) {
  let names = item.table_column_names.map((h) => clean(h));
  let body = item.table_content_values.map((r) => names.map((_, i) => cell(r[i])));
  // A second header row: the first row has no number after its first cell ("EM", "F1" under "Dev"). It is joined to
  // the column names, as many times as there are such rows.
  while (body.length > 1 && body[0].slice(1).some((c) => c) && !body[0].slice(1).some((c) => /\d/.test(c))) {
    names = names.map((h, i) => [h, body[0][i]].filter(Boolean).join(' '));
    body = body.slice(1);
  }
  names = names.map((h, i) => h || `#${i + 1}`);
  const header = names.map((h, i) => (names.indexOf(h) === i ? h : `${h} (${i + 1})`));
  const rows = body;
  return { report: clean(item.claim) + '\n', csv: toCsv([header, ...rows]) };
}

// ---- the engine
let rcweb = null;
export async function engine() {
  if (rcweb) return rcweb;
  const { loadPyodide } = await site('node_modules/pyodide/pyodide.mjs');
  const dir = path.join(SITE, 'public/engine');
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const py = await loadPyodide();
  py.FS.mkdirTree('/rc/reportcheck');
  for (const f of Object.keys(manifest.files)) py.FS.writeFile('/rc/' + f, fs.readFileSync(path.join(dir, f)));
  py.runPython("import sys; sys.path.insert(0, '/rc')");
  rcweb = py.pyimport('rcweb');
  return rcweb;
}
const enc = (s) => new TextEncoder().encode(s);
const call = (fn) => {
  try {
    return JSON.parse(fn());
  } catch (e) {
    return { error: 'engine_error', type: e?.type ?? e?.name };
  }
};

/**
 * One claim checked the way the site checks a report against one table:
 * draft the column meanings, confirm the defaults (as a visitor who presses confirm), prepare and run the rules; then,
 * as the page does on opening, a summary picks the key numbers and Agent v5 re-checks those the rules left open; the
 * result is finished with the agent's resolutions. `send` sends one request body and returns the reply.
 */
export async function checkOne(item, send) {
  const rc = await engine();
  const { report, csv } = convert(item);
  const csvBytes = enc(csv);
  const draft = call(() => rc.draft_contract(csvBytes));
  if (draft.error) return { failed: 'draft:' + draft.error, numbers: [] };
  const rows = initialRows(draft.ok.contract, csv);
  // The page does not let a visitor go on without a metric column or with one it cannot read.
  if (rows.some(rowInvalid) || !rows.some((r) => r.role === 'metric')) return { failed: 'columns', numbers: [] };
  const contract = buildContract(draft.ok.contract, rows);
  const prep = call(() => rc.prepare(csvBytes, enc(report), JSON.stringify(contract)));
  if (prep.error) return { failed: 'prepare:' + prep.error, numbers: [] };
  const confirmed = prep.ok.contract;
  let result = call(() => rc.check_report(csvBytes, enc(report), JSON.stringify(confirmed)));
  if (result.error) return { failed: 'run:' + result.error, numbers: [] };
  const noise = noiseIds(report, result);
  const numbers = result.claims.filter((c) => !noise.has(c.claim_id)).map((c) => c.claim_id);
  const failures = [];
  if (numbers.length) {
    const answers = new Answers();
    // The summary first: its key numbers are the ones the agent re-checks.
    const sum = await converse(
      (given) => call(() => rc.summary_next(enc(report), JSON.stringify(result), JSON.stringify(numbers), JSON.stringify(given), '[]')),
      (body) => send(body, TIMEOUT.whole),
      answers,
    );
    if (sum.error) failures.push('summary:' + sum.error);
    const keys = sum.error ? null : new Set(sum.value.summary.key.map((k) => k.id));
    const plan = call(() => rc.agent_plan(csvBytes, enc(report), JSON.stringify(confirmed), JSON.stringify(result.claims.map((c) => c.claim_id))));
    if (plan.error) failures.push('plan:' + plan.error);
    else {
      const queue = plan.ok.claims.filter((c) => !c.blocked && !noise.has(c.claim_id) && (!keys || keys.has(c.claim_id))).map((c) => c.claim_id);
      const run = await recheck({
        claims: result.claims,
        queue,
        episodes: {},
        answers,
        costOf: () => 0,
        engine: {
          labels: async (id) => call(() => rc.agent_labels(id)).ok ?? {},
          next: async (id, given, done) => call(() => rc.agent_next(id, JSON.stringify(given), JSON.stringify(done))),
        },
        send: (body) => send(body, TIMEOUT.step),
      });
      for (const [id, why] of Object.entries(run.failed)) failures.push(`agent:${id}:${why}`);
      const resolutions = Object.fromEntries(Object.entries(run.episodes).flatMap(([k, e]) => (e.resolution ? [[k, e.resolution]] : [])));
      if (Object.keys(run.episodes).length) {
        const done = call(() => rc.agent_finish(JSON.stringify(resolutions)));
        if (done.error) failures.push('finish:' + done.error);
        else result = done;
      }
    }
  }
  const verdict = new Map(result.findings.map((f) => [f.claim_id, f.verdict]));
  return { numbers: numbers.map((id) => verdict.get(id) ?? 'unresolved'), failures };
}

/** The claim's verdict from its numbers: any number that disagrees makes it 不一致; every number agreeing makes it 一致;
 *  otherwise, or with no number at all, 待确认. A check that could not run, or a request that failed, is 失败. */
export function claimVerdict(out) {
  if (out.failed || out.failures?.length) return '失败';
  if (out.numbers.includes('mismatch')) return '不一致';
  if (out.numbers.length && out.numbers.every((v) => v === 'match')) return '一致';
  return '待确认';
}

/** Whether a claim has a number the site would check: the numbers the engine finds in its text alone, without dates,
 *  codes, list numbers and the like. Decided from the text, so a table that cannot be read changes nothing. */
export async function hasNumbers(item) {
  const rc = await engine();
  const report = convert(item).report;
  const result = call(() => rc.book_start(enc(report)));
  if (result.error) return false;
  const noise = noiseIds(report, result);
  return result.claims.some((c) => !noise.has(c.claim_id));
}
