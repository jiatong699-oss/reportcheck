// Holdout step 1 (docs/holdout.md, revision of 2026-12-22): fix the numbers a full review checks, before anything is
// labelled. For each public workbook in <dir>/real whose summary sheets the site finds, the summary is asked for once
// with a real model, exactly as the page asks it, and the numbers are taken in the page's order (the key numbers
// first, then the rest in report order) up to BOOK_CAP. The list goes to <dir>/picked.json with each workbook's
// SHA-256, where each number is (sheet, cell), and the model and tokens of the summary requests. Nothing is judged; the
// screen shows counts only. Runs once: an existing list is never overwritten.
//   RC_SENDER='["python","sender.py"]' node --experimental-strip-types --no-warnings site/scripts/holdout/pick.mjs --dir <dir> [--cap 0.5]
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { FROZEN, SITE, enc, engine, onList, paths, readWorkbook, reviewIds, sha256, workbooksIn } from './lib.mjs';
import { ranAlready } from './inject.mjs';
import { freezeState, requester, senderReply } from './evaluate.mjs';

const { converse, Answers } = await import(pathToFileURL(path.join(SITE, 'src/lib/recheck.ts')).href);
const { noiseIds } = await import(pathToFileURL(path.join(SITE, 'src/lib/noise.ts')).href);

export async function pickAll(dir, reply, { cap = 0.5, strict = true, log = console.log } = {}) {
  const p = paths(dir);
  const problems = strict ? [...freezeState().problems] : [];
  if (fs.existsSync(p.picked)) problems.push('名单已经定过（picked.json 已存在），按协议不重新定');
  if (ranAlready(dir)) problems.push('评测已经运行过');
  const files = workbooksIn(p.real);
  if (!files.length) problems.push(`${p.real} 里没有 .xlsx 文件`);
  if (problems.length) {
    for (const x of problems) log('不能定名单：' + x);
    return { ok: false, refused: problems };
  }
  const rc = await engine();
  const { send, use } = requester(reply, cap);
  const models = new Set();
  const sent = (body) => (models.add(JSON.parse(body).model), send(body));
  const workbooks = [];
  const failed = [];
  for (const f of files) {
    const bytes = fs.readFileSync(path.join(p.real, f));
    const book = await readWorkbook(bytes, f);
    const entry = { workbook: f, sha256: sha256(bytes), found: !!book.result, numbers: [] };
    if (!book.result) {
      workbooks.push(entry);
      log(`${f}：网站没有找到汇总表，名单 0 个`);
      continue;
    }
    // The summary as the page asks for it, over the same numbers and tables.
    const before = { requests: use.requests, input: use.input, output: use.output };
    const noise = noiseIds(book.text, book.result);
    const shown = book.result.claims.map((c) => c.claim_id).filter((id) => !noise.has(id));
    const tables = JSON.stringify(book.tables.map((t) => ({ name: t.name, columns: t.headers })));
    const summary = await converse(
      (given) => JSON.parse(rc.summary_next(enc(book.text), JSON.stringify(book.result), JSON.stringify(shown), JSON.stringify(given), tables)),
      sent,
      new Answers(),
    );
    entry.summary = { requests: use.requests - before.requests, input_tokens: use.input - before.input, output_tokens: use.output - before.output };
    if (summary.error) {
      failed.push(`${f}：摘要请求失败（${summary.error}）`);
      continue;
    }
    const key = (summary.value.summary.key ?? []).map((k) => k.id);
    const byId = new Map(book.numbers.map((n) => [n.id, n]));
    entry.keys = key.filter((id) => byId.has(id)).length;
    entry.numbers = reviewIds(book, key).flatMap((id) => {
      const n = byId.get(id);
      return n ? [{ sheet: n.sheet, address: n.address, blocked: n.blocked }] : [];
    });
    if (!onList(book, entry)) throw new Error(`${f}：名单里的数在工作簿里找不到`);
    workbooks.push(entry);
    const toLabel = entry.numbers.filter((x) => !x.blocked).length;
    log(`${f}：汇总表上 ${book.numbers.length} 个数，名单 ${entry.numbers.length} 个（其中重点数字 ${entry.keys} 个，要标注 ${toLabel} 个）`);
  }
  if (failed.length) {
    // A list from a failed summary would not be the page's list: nothing is written, and the step can be run again.
    for (const x of failed) log(x);
    log(`没有写名单。本次花了约 $${use.dollars.toFixed(3)}。`);
    return { ok: false, refused: failed, use };
  }
  const list = { frozen: FROZEN, made: new Date().toISOString(), model: [...models].join(', '), use: { requests: use.requests, input_tokens: use.input, output_tokens: use.output, dollars: Number(use.dollars.toFixed(4)) }, workbooks };
  fs.writeFileSync(p.picked, JSON.stringify(list, null, 1));
  const total = workbooks.reduce((a, w) => a + w.numbers.filter((x) => !x.blocked).length, 0);
  log(`名单写在 ${p.picked}：${workbooks.filter((w) => w.found).length} 个工作簿，共 ${total} 个数要标注。摘要请求 ${use.requests} 次，约 $${use.dollars.toFixed(3)}。`);
  return { ok: true, list, use };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
  let close = () => {};
  try {
    if (!arg('--dir') || !process.env.RC_SENDER) throw new Error('用法：RC_SENDER=<发送程序> pick.mjs --dir <数据目录> [--cap 0.5]');
    const sender = senderReply(process.env.RC_SENDER);
    close = sender.close;
    const out = await pickAll(arg('--dir'), sender.reply, { cap: Number(arg('--cap') ?? 0.5) });
    close();
    console.log(out.ok ? 'PICK_OK' : 'PICK_FAIL');
    process.exit(out.ok ? 0 : 1);
  } catch (e) {
    close();
    console.log(e.message);
    console.log('PICK_FAIL');
    process.exit(1);
  }
}
